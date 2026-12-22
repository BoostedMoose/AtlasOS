// Pictures in the form each provider takes.
import { readFileSync } from 'node:fs';
import type { ChatMessage, ImagePart } from '../../kernel/services.ts';

export const dataUrl = (p: ImagePart) => `data:${p.mime};base64,${readFileSync(p.path).toString('base64')}`;

/** Claude takes up to 10 MB per picture in base64, which is a third larger than the file */
export const CLAUDE_IMAGE_BYTES = 7_500_000;

export function claudeRefuses(images: { name: string; size: number }[]): string | undefined {
  const big = images.find((i) => i.size > CLAUDE_IMAGE_BYTES);
  return big && `"${big.name}" is too large for Claude, which takes pictures up to ${CLAUDE_IMAGE_BYTES / 1e6} MB. Make it smaller, or use another model.`;
}

/** Content blocks of a user message: each picture under its name, then the text. */
export function claudeContent(text: string, images: ImagePart[] = []) {
  if (!images.length) return text;
  return [
    ...images.flatMap((p) => [
      { type: 'text' as const, text: `Picture "${p.name}":` },
      { type: 'image' as const, source: { type: 'base64' as const, media_type: p.mime as 'image/png', data: readFileSync(p.path).toString('base64') } },
    ]),
    { type: 'text' as const, text },
  ];
}

/** Input items of a Codex turn. */
export function codexInput(text: string, images: ImagePart[] = []) {
  return [
    ...images.flatMap((p) => [{ type: 'text', text: `Picture "${p.name}":`, text_elements: [] }, { type: 'image', url: dataUrl(p) }]),
    { type: 'text', text, text_elements: [] },
  ];
}

/** A message for an OpenAI-compatible server. */
export function openAiMessage(m: ChatMessage): object {
  const { images, ...rest } = m;
  if (!images?.length) return rest;
  return { ...rest, content: [...images.map((p) => ({ type: 'image_url', image_url: { url: dataUrl(p) } })), { type: 'text', text: m.content }] };
}
