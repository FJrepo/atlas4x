/** Available even when the language or deferred panel chunk could not load. */
export function showReload(doc: Document): void {
  if (doc.getElementById('atlas-reload')) return;
  const notice = doc.createElement('aside');
  notice.id = 'atlas-reload';
  notice.setAttribute('role', 'alert');
  notice.textContent = 'Atlas4X konnte nicht geladen werden. / Atlas4X could not load. ';
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = 'Neu laden / Reload';
  button.onclick = () => doc.defaultView?.location.reload();
  notice.append(button);
  (doc.querySelector('dialog[open]') ?? doc.body).prepend(notice);
}
