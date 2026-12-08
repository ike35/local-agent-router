export function originPattern(value: string) {
  if (typeof value !== 'string' || !value) throw new Error('Invalid allowed origin');
  const wildcard = /^https?:\/\/\*\./.test(value);
  const parsed = new URL(wildcard ? value.replace('*.', 'wildcard.') : value);
  if (
    !['http:', 'https:'].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash ||
    parsed.host.includes('*')
  )
    throw new Error(
      'Allowed origins must be HTTP(S) origins, optionally with a leading subdomain wildcard',
    );
  return { parsed, wildcard };
}

export function originAllowed(origin: string | undefined, allowedOrigins: string[] = []) {
  if (!origin) return false;
  let incoming: URL;
  try {
    incoming = new URL(origin);
  } catch {
    return false;
  }
  if (incoming.origin !== origin || !['http:', 'https:'].includes(incoming.protocol)) return false;
  if (['localhost', '127.0.0.1', '[::1]'].includes(incoming.hostname)) return true;
  return allowedOrigins.some((value) => {
    const { parsed, wildcard } = originPattern(value);
    if (!wildcard) return parsed.origin === incoming.origin;
    const suffix = parsed.hostname.slice('wildcard'.length);
    return (
      incoming.protocol === parsed.protocol &&
      incoming.port === parsed.port &&
      incoming.hostname.endsWith(suffix) &&
      incoming.hostname.length > suffix.length
    );
  });
}
