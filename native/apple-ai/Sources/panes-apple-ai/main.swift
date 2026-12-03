// panes-apple-ai: Apple's on-device model (the Foundation Models framework) behind a minimal OpenAI-compatible
// /v1/chat/completions on 127.0.0.1, so Panes talks to it exactly as it talks to llama-server.
//
//   panes-apple-ai --check              prints {"available":true} or {"available":false,"reason":"..."}, exits 0
//   PANES_AI_KEY=<key> panes-apple-ai --port <n>
//                                       serves until its stdin closes (Panes holds it open while it runs)
//
// Every request but GET /health needs "Authorization: Bearer <key>". Requests with tools are refused (400):
// the framework runs tools itself, in process, which the OpenAI protocol cannot express; Panes then uses its own
// model. One request is answered per connection (Connection: close).
//
// UNVERIFIED: written without a Mac or a Swift compiler, against Apple's documented API (macOS 26). See README.md.

import Foundation
import FoundationModels
import Network

let modelName = "apple-on-device"
let maxRequestBytes = 4 << 20

// MARK: - JSON

func jsonData(_ value: Any) -> Data {
  (try? JSONSerialization.data(withJSONObject: value)) ?? Data("{}".utf8)
}

func jsonLine(_ value: Any) -> String {
  String(decoding: jsonData(value), as: UTF8.self)
}

// MARK: - availability

func availabilityReport() -> [String: Any] {
  let model = SystemLanguageModel.default
  if model.isAvailable { return ["available": true] }
  if case .unavailable(let reason) = model.availability {
    // deviceNotEligible, appleIntelligenceNotEnabled, modelNotReady (Panes reads these names)
    return ["available": false, "reason": String(describing: reason)]
  }
  return ["available": false, "reason": "unknown"]
}

// MARK: - HTTP

struct Request {
  let method: String
  let path: String
  let headers: [String: String]
  let body: Data
}

enum Parse {
  case incomplete
  case bad
  case done(Request)
}

let headerEnd = Data("\r\n\r\n".utf8)

func parse(_ buf: Data) -> Parse {
  guard let end = buf.range(of: headerEnd) else { return .incomplete }
  guard let head = String(data: buf.subdata(in: 0..<end.lowerBound), encoding: .utf8) else { return .bad }
  var lines = head.components(separatedBy: "\r\n")
  let first = lines.removeFirst().split(separator: " ")
  guard first.count >= 2 else { return .bad }
  var headers: [String: String] = [:]
  for line in lines {
    guard let colon = line.firstIndex(of: ":") else { continue }
    let name = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
    headers[name] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
  }
  if headers["transfer-encoding"] != nil { return .bad }  // Panes always sends a Content-Length
  guard let length = Int(headers["content-length"] ?? "0"), length >= 0, length <= maxRequestBytes else {
    return .bad
  }
  let bodyStart = end.upperBound
  if buf.count - bodyStart < length { return .incomplete }
  let path = String(first[1]).split(separator: "?").first.map(String.init) ?? ""
  return .done(
    Request(
      method: String(first[0]), path: path, headers: headers,
      body: buf.subdata(in: bodyStart..<(bodyStart + length))))
}

let reasons = [
  200: "OK", 400: "Bad Request", 401: "Unauthorized", 404: "Not Found", 500: "Internal Server Error",
  503: "Service Unavailable",
]

/// Sends the last bytes of the response and closes the connection once they are out.
func finish(_ conn: NWConnection, _ data: Data) {
  conn.send(
    content: data, contentContext: .finalMessage, isComplete: true,
    completion: .contentProcessed { _ in conn.cancel() })
}

func respond(_ conn: NWConnection, _ status: Int, _ json: Any) {
  let body = jsonData(json)
  let head =
    "HTTP/1.1 \(status) \(reasons[status] ?? "Error")\r\nContent-Type: application/json\r\n"
    + "Content-Length: \(body.count)\r\nConnection: close\r\n\r\n"
  finish(conn, Data(head.utf8) + body)
}

func fail(_ conn: NWConnection, _ status: Int, _ message: String) {
  respond(conn, status, ["error": ["message": message, "type": "panes_apple_ai"]])
}

/// Compares in time independent of where the strings differ.
func sameSecret(_ a: String, _ b: String) -> Bool {
  let x = Array(a.utf8)
  let y = Array(b.utf8)
  guard x.count == y.count else { return false }
  var diff: UInt8 = 0
  for i in 0..<x.count { diff |= x[i] ^ y[i] }
  return diff == 0
}

func read(_ conn: NWConnection, _ buffer: Data, key: String) {
  conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, isComplete, error in
    var buf = buffer
    if let data { buf.append(data) }
    switch parse(buf) {
    case .done(let req):
      route(conn, req, key: key)
    case .bad:
      fail(conn, 400, "Malformed request")
    case .incomplete:
      if error != nil || isComplete || buf.count > maxRequestBytes + 65536 {
        conn.cancel()
      } else {
        read(conn, buf, key: key)
      }
    }
  }
}

func route(_ conn: NWConnection, _ req: Request, key: String) {
  if req.method == "GET" && req.path == "/health" {
    respond(conn, 200, ["status": "ok"])
    return
  }
  guard sameSecret(req.headers["authorization"] ?? "", "Bearer \(key)") else {
    fail(conn, 401, "Invalid API key")
    return
  }
  switch (req.method, req.path) {
  case ("GET", "/v1/models"):
    respond(conn, 200, ["object": "list", "data": [["id": modelName, "object": "model", "owned_by": "apple"]]])
  case ("POST", "/v1/chat/completions"):
    Task { await chat(conn, req.body) }
  default:
    fail(conn, 404, "Not found")
  }
}

// MARK: - chat

/// A message's text: a plain string, or the text parts of a content array.
func text(_ content: Any?) -> String {
  if let s = content as? String { return s }
  if let parts = content as? [[String: Any]] {
    return parts.compactMap { $0["text"] as? String }.joined(separator: "\n")
  }
  return ""
}

/// System messages become the session's instructions; earlier turns are written into the prompt before the last.
func flatten(_ messages: [[String: Any]]) -> (instructions: String, prompt: String) {
  let isSystem = { (m: [String: Any]) -> Bool in
    let role = m["role"] as? String
    return role == "system" || role == "developer"
  }
  let instructions = messages.filter(isSystem).map { text($0["content"]) }.joined(separator: "\n\n")
  let turns = messages.filter { !isSystem($0) }
  guard let last = turns.last else { return (instructions, "") }
  let earlier = turns.dropLast().map { m -> String in
    let who = (m["role"] as? String) == "assistant" ? "Assistant" : "User"
    return "\(who): \(text(m["content"]))"
  }
  if earlier.isEmpty { return (instructions, text(last["content"])) }
  let prompt =
    "Conversation so far:\n\(earlier.joined(separator: "\n"))\n\nUser: \(text(last["content"]))"
  return (instructions, prompt)
}

func completionId() -> String {
  "chatcmpl-" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
}

func chat(_ conn: NWConnection, _ body: Data) async {
  guard let obj = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
    let messages = obj["messages"] as? [[String: Any]], !messages.isEmpty
  else {
    fail(conn, 400, "Expected a JSON body with messages")
    return
  }
  if let tools = obj["tools"] as? [Any], !tools.isEmpty {
    fail(conn, 400, "Tools are not supported by this server")
    return
  }
  guard SystemLanguageModel.default.isAvailable else {
    let reason = availabilityReport()["reason"] as? String ?? "unknown"
    fail(conn, 503, "Apple Intelligence is not available: \(reason)")
    return
  }
  let (instructions, prompt) = flatten(messages)
  guard !prompt.isEmpty else {
    fail(conn, 400, "No user message")
    return
  }
  let temperature = (obj["temperature"] as? NSNumber)?.doubleValue
  let maxTokens =
    ((obj["max_completion_tokens"] as? NSNumber) ?? (obj["max_tokens"] as? NSNumber))?.intValue
  let options = GenerationOptions(
    sampling: temperature == 0 ? .greedy : nil,
    temperature: temperature == 0 ? nil : temperature,
    maximumResponseTokens: maxTokens)
  // a fresh session per request: Panes sends the whole conversation each time
  let session =
    instructions.isEmpty ? LanguageModelSession() : LanguageModelSession(instructions: instructions)
  let id = completionId()
  let created = Int(Date().timeIntervalSince1970)

  if (obj["stream"] as? Bool) != true {
    do {
      let response = try await session.respond(to: prompt, options: options)
      respond(
        conn, 200,
        [
          "id": id, "object": "chat.completion", "created": created, "model": modelName,
          "choices": [
            [
              "index": 0, "message": ["role": "assistant", "content": response.content],
              "finish_reason": "stop",
            ]
          ],
          "usage": ["prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0],
        ])
    } catch {
      // context too long, a guardrail, the model went away: Panes falls back to its own model
      fail(conn, 500, String(describing: error))
    }
    return
  }

  let head =
    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\n"
    + "Connection: close\r\n\r\n"
  conn.send(content: Data(head.utf8), completion: .contentProcessed { _ in })
  let event = { (payload: Any) in
    conn.send(content: Data("data: \(jsonLine(payload))\n\n".utf8), completion: .contentProcessed { _ in })
  }
  let chunk = { (delta: [String: Any], finishReason: Any) -> [String: Any] in
    [
      "id": id, "object": "chat.completion.chunk", "created": created, "model": modelName,
      "choices": [["index": 0, "delta": delta, "finish_reason": finishReason]],
    ]
  }
  // the framework streams snapshots (the whole text so far); the OpenAI protocol wants what is new in each
  var sentScalars = 0
  var first = true
  do {
    for try await snapshot in session.streamResponse(to: prompt, options: options) {
      let scalars = Array(snapshot.content.unicodeScalars)
      guard scalars.count > sentScalars else { continue }
      var view = String.UnicodeScalarView()
      view.append(contentsOf: scalars[sentScalars...])
      sentScalars = scalars.count
      var delta: [String: Any] = ["content": String(view)]
      if first { delta["role"] = "assistant" }
      first = false
      event(chunk(delta, NSNull()))
    }
    event(chunk([:], "stop"))
  } catch {
    event(["error": ["message": String(describing: error), "type": "panes_apple_ai"]])
  }
  finish(conn, Data("data: [DONE]\n\n".utf8))
}

// MARK: - main

let args = CommandLine.arguments

if args.contains("--check") {
  print(jsonLine(availabilityReport()))
  exit(0)
}

guard let portFlag = args.firstIndex(of: "--port"), portFlag + 1 < args.count,
  let portNumber = UInt16(args[portFlag + 1]), let port = NWEndpoint.Port(rawValue: portNumber)
else {
  FileHandle.standardError.write(Data("usage: panes-apple-ai --check | --port <n>\n".utf8))
  exit(2)
}
guard let key = ProcessInfo.processInfo.environment["PANES_AI_KEY"], key.utf8.count >= 32 else {
  FileHandle.standardError.write(Data("PANES_AI_KEY must be set\n".utf8))
  exit(2)
}

// never outlive Panes: it holds stdin open, so end of input means it has gone
Thread.detachNewThread {
  while !FileHandle.standardInput.availableData.isEmpty {}
  exit(0)
}

let queue = DispatchQueue(label: "panes-apple-ai")
let params = NWParameters.tcp
params.acceptLocalOnly = true
params.requiredLocalEndpoint = NWEndpoint.hostPort(host: "127.0.0.1", port: port)
let listener: NWListener
do {
  listener = try NWListener(using: params)
} catch {
  FileHandle.standardError.write(Data("listen failed: \(error)\n".utf8))
  exit(1)
}
listener.stateUpdateHandler = { state in
  if case .failed(let error) = state {
    FileHandle.standardError.write(Data("listener failed: \(error)\n".utf8))
    exit(1)
  }
}
listener.newConnectionHandler = { conn in
  conn.start(queue: queue)
  read(conn, Data(), key: key)
}
listener.start(queue: queue)
dispatchMain()
