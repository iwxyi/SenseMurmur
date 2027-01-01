import type { FileItem } from './resourceCatalog';

export function isResourceHtml(item: Pick<FileItem,'name'|'category'|'kind'|'mimeType'|'libraryFile'>) {
  return /^(html|web)$/i.test(item.kind) || /^(html|web)$/i.test(item.category)
    || /^(text\/html|application\/xhtml\+xml)(?:;|$)/i.test(item.mimeType)
    || /\.x?html?$/i.test(item.libraryFile?.name || item.name);
}

// Parse in a document without a browsing context. Never attach resource nodes to the app.
export function resourceHtmlDocument(html: string, full: boolean) {
  const doc = document.implementation.createHTMLDocument('');
  doc.documentElement.innerHTML = html.trim().replace(/^```(?:html)?\s*/i, '').replace(/\s*```$/, '');
  doc.querySelectorAll('script,meta,base,link,iframe,object,embed,frame,frameset,portal').forEach(el => el.remove());
  doc.querySelectorAll('a,area').forEach(el => {
    el.removeAttribute('href');
    el.removeAttribute('xlink:href');
  });
  const policy = doc.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";
  doc.head.prepend(policy);
  const style = doc.createElement('style');
  style.textContent = 'html{overflow-wrap:anywhere} img,svg,video,canvas{max-width:100%} *{animation:none!important;transition:none!important}'
    + (full ? '' : 'html,body{overflow:hidden!important}');
  doc.head.append(style);
  return '<!doctype html>' + doc.documentElement.outerHTML;
}
