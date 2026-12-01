/** Match the exact paths, single splats and named path segments in the assembled _headers. */
export function pagesHeaders(source) {
  const rules = [];
  for (const line of source.split('\n').filter(Boolean)) {
    if (/^\s/.test(line)) {
      const colon = line.indexOf(':');
      rules.at(-1).values[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
      continue;
    }
    const pattern = line
      .split('/')
      .map((part) => {
        if (/^:[a-z]\w*$/i.test(part)) return '[^/]+';
        return part
          .split('*')
          .map((literal) => literal.replace(/[^\w/-]/g, '\\$&'))
          .join('.*');
      })
      .join('/');
    rules.push({ pattern: new RegExp('^' + pattern + '$'), values: {} });
  }
  return rules;
}
