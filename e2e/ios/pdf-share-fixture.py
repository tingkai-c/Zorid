from http.server import BaseHTTPRequestHandler, HTTPServer

PAGE = br"""<!doctype html>
<meta charset="utf-8">
<title>Zorid PDF share verification</title>
<script>
(async () => {
  try {
    const plugin = window.Capacitor.Plugins.PDFShare;
    if ((await plugin.pending()).files.length !== 0) throw Error("dirty queue");
    await fetch("/ready");
    let file;
    for (let attempt = 0; attempt < 120 && !file; attempt++) {
      file = (await plugin.pending()).files[0];
      if (!file) await new Promise(resolve => setTimeout(resolve, 250));
    }
    const bytes = "%PDF-1.4\n" + "x".repeat(512 * 1024) + "%%EOF\n";
    if (file?.id !== "6f97f4ce-80f6-4f36-8f92-c61356d650a1" ||
        file.name !== "fixture.pdf" || file.size !== bytes.length) {
      throw Error("queue metadata");
    }
    const chunkSize = 512 * 1024;
    const first = await plugin.read({ id: file.id, offset: 0 });
    const last = await plugin.read({ id: file.id, offset: chunkSize });
    if (first.done || !last.done || atob(first.base64) !== bytes.slice(0, chunkSize) ||
        atob(last.base64) !== bytes.slice(chunkSize)) {
      throw Error("chunk bytes");
    }
    await plugin.remove({ id: file.id });
    await plugin.remove({ id: file.id });
    if ((await plugin.pending()).files.length !== 0) throw Error("entry still pending");
    await fetch("/passed");
  } catch (error) {
    await fetch("/failed?reason=" + encodeURIComponent(error.message));
  }
})();
</script>
"""


class FixtureHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/":
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(PAGE)
        else:
            self.send_response(204)
            self.end_headers()


HTTPServer(("127.0.0.1", 4173), FixtureHandler).serve_forever()
