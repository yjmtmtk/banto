/** Sends one file. Large ones go in parts, a part that fails is tried again, and a file sent before goes on where it stopped. */
async function sendFile(base, file, key, progress = () => {}) {
  const ask = async (path, init = {}) => {
    const res = await fetch(base + path, { ...init, headers: { "Accept-Language": document.documentElement.lang || navigator.language, ...(key ? { Authorization: `Bearer ${key}` } : {}), ...init.headers } });
    const body = await res.json();
    if (body.error) throw Object.assign(new Error(), body.error, { message: body.error.text ?? body.error.message });
    return body;
  };
  const type = file.type || "application/octet-stream";
  if (file.size <= 16 * 1024 * 1024) return (await ask(`/api/files?name=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "Content-Type": type }, body: file })).file;
  const { upload, partSize, parts, have } = await ask("/api/uploads", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: file.name, type, size: file.size, mark: String(file.lastModified) }) });
  const left = Array.from({ length: parts }, (_, i) => i + 1).filter((n) => !have.includes(n));
  let done = parts - left.length;
  progress(done / parts);
  const again = async (work) => {
    for (let wait = 1000; ; wait *= 2) {
      try { return await work(); } catch (e) {
        if ((e.code && e.code !== "internal") || wait > 32000) throw e;
        await new Promise((next) => setTimeout(next, wait));
      }
    }
  };
  await Promise.all([1, 2, 3].map(async () => {
    for (let n = left.shift(); n; n = left.shift()) {
      const part = file.slice((n - 1) * partSize, n * partSize);
      await again(() => ask(`/api/uploads/${upload}/${n}`, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: part }));
      progress(++done / parts);
    }
  }));
  return (await again(() => ask(`/api/uploads/${upload}`, { method: "POST" }))).file;
}
