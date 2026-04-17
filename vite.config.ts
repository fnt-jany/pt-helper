import { defineConfig } from 'vite'
import type { ViteDevServer } from 'vite'
import type { IncomingMessage, ServerResponse } from 'node:http'
import react from '@vitejs/plugin-react'

const contentTypePlugin = {
  name: 'content-type-plugin',
  configureServer(server: ViteDevServer) {
    server.middlewares.use((req: IncomingMessage, res: ServerResponse, next: () => void) => {
      if (req.url?.endsWith('.yaml')) {
        res.setHeader('Content-Type', 'text/yaml; charset=utf-8')
      }
      if (req.url?.endsWith('.txt')) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      }
      next()
    })
  },
}

export default defineConfig({
  server: {
    allowedHosts: ['pt.fnt-works.com', 'day4.fnt-works.com'],
  },
  plugins: [react(), contentTypePlugin],
})
