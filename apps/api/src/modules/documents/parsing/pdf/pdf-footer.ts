export const PDF_FOOTER_STRATEGY = 'pdf-footer-v1';

const pagination =
  /^(?:page\s+\d+(?:\s*(?:of|\/)\s*\d+)?|第\s*\d+\s*[页頁](?:\s*[\/／]\s*共?\s*\d+\s*[页頁]?)?|\d+\s*\/\s*\d+)$/iu;

/** Retain uncertain content. Only discard standalone pagination markers. */
export function pdfFooterText(text: string, page: number): string {
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines
    .filter((line) => {
      const marker = line
        .normalize('NFKC')
        .replace(/^[-–—\s]+|[-–—\s]+$/gu, '');
      return marker !== String(page) && !pagination.test(marker);
    })
    .join(' ')
    .replace(/[\\`*_{}\[\]<>&!|~$#]/g, '\\$&')
    .replace(/^(\d+)([.)])\s/u, '$1\\$2 ');
}
