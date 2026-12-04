// Fast zero-dependency Server-Sent Events (SSE) parser over ReadableStream.

export async function* parseSSE(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let eventName = '';
  let dataLines = [];

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let idx;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        let line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);

        if (line === '') {
          if (dataLines.length > 0) {
            yield { event: eventName || 'message', data: dataLines.join('\n') };
            eventName = '';
            dataLines = [];
          }
          continue;
        }
        if (line.startsWith(':')) continue;
        const colon = line.indexOf(':');
        const field = colon === -1 ? line : line.slice(0, colon);
        let val = colon === -1 ? '' : line.slice(colon + 1);
        if (val.startsWith(' ')) val = val.slice(1);

        if (field === 'event') eventName = val;
        else if (field === 'data') dataLines.push(val);
      }
    }

    const tail = decoder.decode();
    if (tail) buffer += tail;
    if (buffer.trim()) {
      for (const raw of buffer.split(/\r?\n/)) {
        if (raw.startsWith('data:')) {
          dataLines.push(raw.slice(5).trimStart());
        }
      }
    }
    if (dataLines.length > 0) {
      yield { event: eventName || 'message', data: dataLines.join('\n') };
    }
  } finally {
    reader.releaseLock();
  }
}
