import { parseInline, type Inline } from '@shared/ai/markdown'

function Nodes({ nodes }: { nodes: Inline[] }): React.JSX.Element {
  return (
    <>
      {nodes.map((n, i) => {
        switch (n.t) {
          case 'text':
            return n.text
          case 'code':
            return <code key={i}>{n.text}</code>
          case 'strong':
            return (
              <strong key={i}>
                <Nodes nodes={n.children} />
              </strong>
            )
          case 'em':
            return (
              <em key={i}>
                <Nodes nodes={n.children} />
              </em>
            )
          case 'u':
            return (
              <u key={i}>
                <Nodes nodes={n.children} />
              </u>
            )
          case 's':
            return (
              <s key={i}>
                <Nodes nodes={n.children} />
              </s>
            )
          case 'link':
            return (
              <a key={i} href={n.href} target="_blank" rel="noopener noreferrer">
                <Nodes nodes={n.children} />
              </a>
            )
        }
      })}
    </>
  )
}

/**
 * A chat message as written in Panes (bold, italic, underline, struck, code, links: the chat box's Ctrl+B and the
 * rest), drawn from a parsed tree, never as HTML. Line breaks stay as typed.
 */
export function InlineText({ text }: { text: string }): React.JSX.Element {
  return (
    <>
      {text.split('\n').map((line, i) => (
        <span key={i}>
          {i > 0 && <br />}
          <Nodes nodes={parseInline(line)} />
        </span>
      ))}
    </>
  )
}
