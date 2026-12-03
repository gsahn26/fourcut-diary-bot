export const DOMAIN: string
export const kstNow: () => string
export const chunkLine: (h: { chunk: { id: string; section: string; text: string } }) => string
export function buildMessages(
  question: string,
  hits: { chunk: { id: string; section: string; text: string }; score: number; method: string }[],
  weak: boolean,
  now?: string,
  opts?: { lengthRule?: string; strictAbsence?: boolean },
): { role: 'system' | 'user'; content: string }[]
