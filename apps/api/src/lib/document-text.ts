// Extrai o texto de documentos enviados pelo usuário (material de produto): PDF, Word (.docx) e
// PowerPoint (.pptx). DOCX e PPTX são zips de XML: o texto fica nas tags <w:t> e <a:t>.
import { unzipSync, strFromU8 } from "fflate";
import { extractText, getDocumentProxy } from "unpdf";

export const DOCUMENT_EXTENSIONS = ["pdf", "docx", "pptx"] as const;
export type DocumentExtension = (typeof DOCUMENT_EXTENSIONS)[number];

export function documentExtension(filename: string): DocumentExtension | null {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  return (DOCUMENT_EXTENSIONS as readonly string[]).includes(ext) ? (ext as DocumentExtension) : null;
}

const decodeXml = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

// Junta o texto das tags de um XML do Office, quebrando linha a cada parágrafo (<w:p> / <a:p>).
function officeXmlText(xml: string, textTag: "w:t" | "a:t", paragraphTag: "w:p" | "a:p"): string {
  const paragraphs = xml.split(new RegExp(`</${paragraphTag}>`));
  const re = new RegExp(`<${textTag}(?:\\s[^>]*)?>([^<]*)</${textTag}>`, "g");
  return paragraphs
    .map((p) => Array.from(p.matchAll(re), (m) => decodeXml(m[1])).join(""))
    .filter((line) => line.trim())
    .join("\n");
}

function docxText(buffer: Buffer): string {
  const files = unzipSync(new Uint8Array(buffer), { filter: (f) => /^word\/(document|header\d*|footer\d*)\.xml$/.test(f.name) });
  const main = files["word/document.xml"];
  if (!main) throw new Error("arquivo Word inválido");
  return officeXmlText(strFromU8(main), "w:t", "w:p");
}

function pptxText(buffer: Buffer): string {
  const files = unzipSync(new Uint8Array(buffer), { filter: (f) => /^ppt\/(slides\/slide|notesSlides\/notesSlide)\d+\.xml$/.test(f.name) });
  const num = (name: string) => Number(name.match(/(\d+)\.xml$/)?.[1] ?? 0);
  const slides = Object.keys(files).filter((n) => n.startsWith("ppt/slides/")).sort((a, b) => num(a) - num(b));
  if (!slides.length) throw new Error("apresentação PowerPoint sem slides");
  return slides
    .map((name) => {
      const notes = files[`ppt/notesSlides/notesSlide${num(name)}.xml`];
      const body = officeXmlText(strFromU8(files[name]), "a:t", "a:p");
      const noteText = notes ? officeXmlText(strFromU8(notes), "a:t", "a:p") : "";
      return `Slide ${num(name)}\n${body}${noteText ? `\nNotas: ${noteText}` : ""}`;
    })
    .join("\n\n");
}

async function pdfText(buffer: Buffer): Promise<string> {
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const { text } = await extractText(pdf, { mergePages: true });
  return text;
}

export async function extractDocumentText(buffer: Buffer, ext: DocumentExtension): Promise<string> {
  const text = ext === "pdf" ? await pdfText(buffer) : ext === "docx" ? docxText(buffer) : pptxText(buffer);
  const clean = text.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (!clean) throw new Error(ext === "pdf" ? "o PDF não tem texto (pode ser imagem escaneada)" : "o documento não tem texto");
  return clean;
}
