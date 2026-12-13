const VALID_INT_STRING = /^(?:\d+|\d{1,3}(?:,\d{3})+)$/;
const CONTENT_LOOPS_PATTERN = /(?:^|[^\w.,+-])([0-9,]+)\s*loops\b/i;

export function parsePositiveLoopCount(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!VALID_INT_STRING.test(trimmed)) return null;
    value = Number(trimmed.replace(/,/g, ''));
  }
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function parseLoopsFromText(text) {
  const match = typeof text === 'string' && text.match(CONTENT_LOOPS_PATTERN);
  return match ? parsePositiveLoopCount(match[1]) : null;
}

export function parseArchivedLoopCount({ tags, content, title }) {
  const loopTag = Array.isArray(tags)
    ? tags.find((tag) => Array.isArray(tag) && tag[0] === 'loops')
    : undefined;
  return parsePositiveLoopCount(loopTag?.[1])
    ?? parseLoopsFromText(content)
    ?? parseLoopsFromText(title);
}
