// Keep format detection independent of the lazy media and document decoders.
const imageTypes: Record<string, string> = {
  jpg: 'jpeg', jpeg: 'jpeg', jpe: 'jpeg', jfif: 'jpeg', png: 'png', apng: 'apng', gif: 'gif',
  bmp: 'bmp', webp: 'webp', avif: 'avif', heic: 'heic', heif: 'heif', tif: 'tiff', tiff: 'tiff',
  ico: 'x-icon', jxl: 'jxl', jp2: 'jp2',
};
const videoTypes: Record<string, string> = {
  mp4: 'mp4', webm: 'webm', mov: 'quicktime', qt: 'quicktime', mkv: 'x-matroska', avi: 'x-msvideo',
  m4v: 'x-m4v', mpg: 'mpeg', mpeg: 'mpeg', '3gp': '3gpp', '3g2': '3gpp2', ogv: 'ogg',
  mts: 'mp2t', m2ts: 'mp2t', flv: 'x-flv', wmv: 'x-ms-wmv',
};
export const videoAccept = Object.keys(videoTypes).map(ext => '.' + ext);
export const imageAccept = Object.keys(imageTypes).map(ext => '.' + ext);

export function mediaMime(name: string, mime = '') {
  const type = mime.split(';')[0].toLowerCase().trim();
  const dot = name.lastIndexOf('.');
  if (dot >= 0) {
    const ext = name.slice(dot + 1).toLowerCase();
    if (ext === 'ts' && type === 'video/mp2t') return 'text/typescript';
    if (type && type !== 'application/octet-stream' && type !== 'binary/octet-stream') return type;
    if (Object.hasOwn(imageTypes, ext)) return 'image/' + imageTypes[ext];
    if (Object.hasOwn(videoTypes, ext)) return 'video/' + videoTypes[ext];
  }
  return type;
}

export function mediaFile(file: File) {
  const type = mediaMime(file.name, file.type);
  return type === file.type ? file : new File([file], file.name, { type, lastModified: file.lastModified });
}

const textNames = /(?:^|\/)(?:readme|license|makefile|dockerfile)$|\.(?:txt|text|mdx?|markdown|rst|adoc|tex|org|csv|tsv|json[lc5]?|ndjson|xml|ya?ml|toml|ini|conf|cfg|properties|log|html?|svg|css|scss|less|mmd|sql|graphql|[cm]?[jt]sx?|vue|svelte|py|rb|php|go|rs|java|kt|swift|c|h|cpp|hpp|cs|sh|bash|zsh|ps1|lua|r|dart|srt|vtt|ass|lrc|diff|patch)$/i;
export function isTextResource(name: string, mime = '') {
  return textNames.test(name) || /^(?:text\/|application\/(?:[\w.-]+\+)?(?:json|xml|javascript|yaml|toml|x-ndjson|sql)(?:;|$))/i.test(mime);
}

export async function readResourceText(blob: Blob, limit: number) {
  const bytes = new Uint8Array(await blob.slice(0, limit).arrayBuffer());
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
    : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding).decode(bytes, { stream: blob.size > limit });
}
