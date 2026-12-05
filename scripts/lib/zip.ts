import { createReadStream } from 'node:fs';
import { Unzip, UnzipInflate } from 'fflate';

/**
 * Stream a zip file, calling onLine for every text line of the selected entries.
 * Lines are delivered without the trailing newline. Memory stays bounded even for
 * the 270 MB stop_times.txt.
 */
export async function streamZipLines(
  zipPath: string,
  wanted: (name: string) => boolean,
  onLine: (name: string, line: string) => void,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const pending = new Set<string>();
    let inputDone = false;
    const maybeDone = () => inputDone && pending.size === 0 && resolve();

    const uz = new Unzip((file) => {
      if (!wanted(file.name)) return;
      pending.add(file.name);
      const dec = new TextDecoder('utf-8');
      let rest = '';
      file.ondata = (err, chunk, final) => {
        if (err) return reject(err);
        const text = rest + dec.decode(chunk, { stream: !final });
        const parts = text.split('\n');
        rest = final ? '' : (parts.pop() ?? '');
        for (const p of parts) {
          const l = p.endsWith('\r') ? p.slice(0, -1) : p;
          if (l.length) onLine(file.name, l);
        }
        if (final) {
          pending.delete(file.name);
          maybeDone();
        }
      };
      file.start();
    });
    uz.register(UnzipInflate);

    const rs = createReadStream(zipPath, { highWaterMark: 1 << 20 });
    rs.on('data', (c) => uz.push(c as Uint8Array, false));
    rs.on('end', () => {
      uz.push(new Uint8Array(0), true);
      inputDone = true;
      maybeDone();
    });
    rs.on('error', reject);
  });
}
