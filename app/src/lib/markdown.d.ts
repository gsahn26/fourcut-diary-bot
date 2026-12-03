export type Inline =
  | { t: 'text'; v: string } | { t: 'code'; v: string } | { t: 'link'; v: string }
  | { t: 'cite'; ids: string[] } | { t: 'bold'; c: Inline[] } | { t: 'em'; c: Inline[] }
export type Block =
  | { t: 'p'; lines: Inline[][] } | { t: 'h'; c: Inline[] } | { t: 'code'; v: string }
  | { t: 'ul'; items: Inline[][] } | { t: 'ol'; items: Inline[][] }
export function parseInline(text: string): Inline[]
export function parseBlocks(text: string): Block[]
