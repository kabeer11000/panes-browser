// swift-tools-version: 6.0
// The Apple Intelligence helper Panes downloads on demand (see src/main/ai/apple.ts). Build on a Mac: ./build.sh
import PackageDescription

let package = Package(
  name: "panes-apple-ai",
  // the Foundation Models framework starts with macOS 26
  platforms: [.macOS("26.0")],
  targets: [
    .executableTarget(
      name: "panes-apple-ai",
      path: "Sources/panes-apple-ai",
      // Network's callbacks and the async model calls mix queues and tasks; Swift 5 mode keeps that simple
      swiftSettings: [.swiftLanguageMode(.v5)]
    )
  ]
)
