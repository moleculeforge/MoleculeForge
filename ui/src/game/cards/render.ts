/** Turning the game's vector cards into files: PNG for sharing, PDF for printing. Everything happens on the device. */
import latin400 from "@fontsource/mitr/files/mitr-latin-400-normal.woff2?inline";
import latin500 from "@fontsource/mitr/files/mitr-latin-500-normal.woff2?inline";
import thai400 from "@fontsource/mitr/files/mitr-thai-400-normal.woff2?inline";
import thai500 from "@fontsource/mitr/files/mitr-thai-500-normal.woff2?inline";
import { base64ToBytes, saveFile } from "@/lib/files";
import { svgUrl } from "../lib/svg";

const THAI = "U+0E01-0E5B, U+200C-200D, U+25CC";
/** A picture is drawn on its own, without the page's fonts, so it has to bring them. */
export const FONT_STYLE = `<style>${([[latin400, 400, ""], [latin500, 500, ""], [thai400, 400, THAI], [thai500, 500, THAI]] as const)
  .map(([url, weight, range]) => `@font-face{font-family:Mitr;font-weight:${weight};src:url(${url}) format("woff2")${range ? `;unicode-range:${range}` : ""}}`)
  .join("")}text{font-family:Mitr,"IBM Plex Sans Thai",sans-serif}</style>`;

export const withFonts = (svg: string): string => svg.replace(/^(<svg[^>]*>)/, `$1${FONT_STYLE}`);

async function toCanvas(svg: string, width: number, height: number): Promise<HTMLCanvasElement> {
  const image = new Image(width, height);
  image.src = svgUrl(withFonts(svg));
  await image.decode();
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [width, height];
  const g = canvas.getContext("2d");
  if (!g) throw new Error("This browser has no canvas to draw the picture on.");
  g.drawImage(image, 0, 0, width, height);
  return canvas;
}
const bytesOf = async (canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Uint8Array> => base64ToBytes(canvas.toDataURL(type, quality).split(",")[1]!);

export const svgToPng = async (svg: string, width: number, height: number): Promise<Uint8Array> => bytesOf(await toCanvas(svg, width, height), "image/png");

/** One page holding one JPEG: the smallest PDF that prints everywhere. Sizes are in points (1/72 inch). */
export function pdfFromJpeg(jpeg: Uint8Array, pixels: readonly [number, number], page: readonly [number, number], title: string): Uint8Array {
  const text = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const add = (piece: string | Uint8Array) => {
    const bytes = typeof piece === "string" ? text.encode(piece) : piece;
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (body: string, stream?: Uint8Array) => {
    offsets.push(length);
    add(`${offsets.length} 0 obj\n${body}`);
    if (stream) {
      add("\nstream\n");
      add(stream);
      add("\nendstream");
    }
    add("\nendobj\n");
  };
  // UTF-16BE with a byte order mark is how a PDF spells anything beyond ASCII.
  const utf16 = `<FEFF${[...title].flatMap((c) => Array.from({ length: c.length }, (_v, i) => c.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0"))).join("")}>`;
  const content = text.encode(`q ${page[0]} 0 0 ${page[1]} 0 0 cm /Picture Do Q`);
  add("%PDF-1.4\n");
  add(Uint8Array.from([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  object("<< /Type /Catalog /Pages 2 0 R >>");
  object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page[0]} ${page[1]}] /Resources << /XObject << /Picture 4 0 R >> >> /Contents 5 0 R >>`);
  object(`<< /Type /XObject /Subtype /Image /Width ${pixels[0]} /Height ${pixels[1]} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`, jpeg);
  object(`<< /Length ${content.length} >>`, content);
  object(`<< /Title ${utf16} /Producer (MoleculeForge) >>`);
  const table = length;
  add(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`);
  add(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${table}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** `size` is the drawing's own size; the page is that many points large, printed at `scale` pixels per point. */
export async function svgToPdf(svg: string, size: readonly [number, number], title: string, scale = 3): Promise<Uint8Array> {
  const pixels = [Math.round(size[0] * scale), Math.round(size[1] * scale)] as const;
  const canvas = await toCanvas(svg, pixels[0], pixels[1]);
  return pdfFromJpeg(await bytesOf(canvas, "image/jpeg", 0.94), pixels, size, title);
}

export const savePng = async (svg: string, size: readonly [number, number], name: string): Promise<boolean> => saveFile(`${name}.png`, await svgToPng(svg, size[0], size[1]), [{ name: "PNG", extensions: ["png"] }]);
export const savePdf = async (svg: string, size: readonly [number, number], name: string, title: string): Promise<boolean> => saveFile(`${name}.pdf`, await svgToPdf(svg, size, title), [{ name: "PDF", extensions: ["pdf"] }]);
export const saveSvg = (svg: string, name: string): Promise<boolean> => saveFile(`${name}.svg`, withFonts(svg), [{ name: "SVG", extensions: ["svg"] }]);

/** Offer a picture to the device's own share sheet; where there is none it is saved instead. False when the player changed their mind. */
export async function sharePng(svg: string, size: readonly [number, number], name: string, text: string): Promise<boolean> {
  const bytes = await svgToPng(svg, size[0], size[1]);
  const file = new File([new Uint8Array(bytes)], `${name}.png`, { type: "image/png" });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], text });
      return true;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return false;
      if (!(error instanceof DOMException)) throw error;
      // The share sheet refused the picture: save it.
    }
  }
  return saveFile(`${name}.png`, bytes, [{ name: "PNG", extensions: ["png"] }]);
}
