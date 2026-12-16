// Parses a VTP file and builds the texture tables off the main thread.

import { parseVtp } from "./vtp";
import { buildWeb } from "./build";

self.onmessage = async (e: MessageEvent<File>) => {
  const post = (msg: unknown, transfer: Transferable[] = []) =>
    (self as unknown as Worker).postMessage(msg, transfer);
  try {
    post({ kind: "progress", message: "reading file" });
    const buffer = await e.data.arrayBuffer();
    post({ kind: "progress", message: "parsing VTP" });
    const pd = parseVtp(buffer);
    const web = buildWeb(pd, stage => post({ kind: "progress", message: `building ${stage}` }));
    const transfer = [web.points, web.triangles, web.faces, web.filaments, web.nodes].map(t => t.data.buffer);
    post({ kind: "done", web }, transfer);
  } catch (err) {
    post({ kind: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
