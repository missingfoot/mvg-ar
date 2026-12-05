import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig, type Plugin } from 'vite';
import { DeparturesProxy, handleRequest } from './src/live/proxy-core.ts';

/** Dev-server twin of netlify/functions/departures.ts. */
function departuresProxy(): Plugin {
  const proxy = new DeparturesProxy();
  return {
    name: 'mvg-departures-proxy',
    configureServer(server) {
      server.middlewares.use('/api/departures', async (req, res) => {
        const response = await handleRequest(proxy, new Request(`http://local${req.originalUrl ?? req.url}`));
        res.statusCode = response.status;
        response.headers.forEach((v, k) => res.setHeader(k, v));
        res.end(await response.text());
      });
      server.httpServer?.once('listening', () => {
        setTimeout(() => {
          console.log('\n  Desktop debug view:  /           AR view (phone):  /ar.html');
          console.log('  On the iPhone: open the Network https:// URL above + "/ar.html", accept the self-signed certificate.\n');
        }, 50);
      });
    },
  };
}

export default defineConfig(({ command }) => ({
  // HTTPS is needed for camera, GPS and motion sensors on phones; only for the dev server.
  plugins: [...(command === 'serve' ? [basicSsl()] : []), departuresProxy()],
  server: { host: true, port: 5173 },
  preview: { host: true },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 800, // three.js alone is ~540 kB
    rollupOptions: { input: { main: 'index.html', ar: 'ar.html' } },
  },
}));
