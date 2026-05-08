import express from 'express'
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const distDir = path.join(__dirname, 'dist')
const dataDir = path.join(__dirname, 'data')
const exerciseLibraryPath = path.join(dataDir, 'exercise-library.json')
const app = express()
const execFileAsync = promisify(execFile)

app.use(express.json({ limit: '1mb' }))

function decodeEscapedJsonString(value) {
  return JSON.parse(`"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
}

function normalizeHttpUrl(value) {
  return value.replace(/^http:\/\//i, 'https://')
}

async function loadExerciseLibraryFile() {
  try {
    const raw = await fs.readFile(exerciseLibraryPath, 'utf8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return {}
    }
    throw error
  }
}

async function saveExerciseLibraryFile(library) {
  await fs.mkdir(dataDir, { recursive: true })
  await fs.writeFile(exerciseLibraryPath, JSON.stringify(library, null, 2), 'utf8')
}

app.get('/api/exercise-library', async (_req, res) => {
  try {
    const library = await loadExerciseLibraryFile()
    res.json({ library })
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : String(error),
    })
  }
})

app.put('/api/exercise-library', async (req, res) => {
  const library = req.body?.library
  if (!library || typeof library !== 'object' || Array.isArray(library)) {
    res.status(400).json({ error: 'invalid library' })
    return
  }

  try {
    await saveExerciseLibraryFile(library)
    res.json({ ok: true })
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : String(error),
    })
  }
})


app.use('/api/naver-images', async (req, res, next) => {
  if (req.method !== 'GET') {
    next()
    return
  }

  const query = String(req.query.q ?? '').trim()
  if (!query) {
    res.status(400).json({ error: 'missing q' })
    return
  }

  try {
    const searchTerm = `${query} \uC6B4\uB3D9 \uC790\uC138`
    const searchUrl = `https://search.naver.com/search.naver?where=image&sm=tab_jum&query=${encodeURIComponent(searchTerm)}`
    const { stdout } = await execFileAsync(
      'curl.exe',
      [
        '-L',
        '-k',
        '--silent',
        '--show-error',
        '--user-agent',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
        '--header',
        'Accept-Language: ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
        searchUrl,
      ],
      { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
    )

    const html = stdout
    const candidates = [...html.matchAll(/"thumb":"([^"]+)".+?"link":"([^"]+)".+?"originalUrl":"([^"]+)"/gs)]
      .map((match) => ({
        thumbUrl: decodeEscapedJsonString(match[1]),
        sourceUrl: normalizeHttpUrl(decodeEscapedJsonString(match[2])),
        imageUrl: normalizeHttpUrl(decodeEscapedJsonString(match[3])),
      }))
      .filter((candidate) => candidate.thumbUrl && candidate.imageUrl)
      .filter((candidate, index, list) => list.findIndex((item) => item.imageUrl === candidate.imageUrl) === index)
      .slice(0, 12)

    if (!candidates.length) {
      res.status(404).json({ error: 'no image' })
      return
    }

    res.json({
      candidates,
      searchTerm,
    })
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : String(error),
    })
  }
})

app.get('/api/health', (_req, res) => {
  res.json({ ok: true })
})

app.use('/api/image-proxy', async (req, res, next) => {
  if (req.method !== 'GET') {
    next()
    return
  }

  const targetUrl = String(req.query.url ?? '').trim()
  if (!targetUrl) {
    res.status(400).json({ error: 'missing url' })
    return
  }

  try {
    const { stdout } = await execFileAsync(
      'curl.exe',
      [
        '-L',
        '-k',
        '--silent',
        '--show-error',
        '--user-agent',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
        '--referer',
        'https://search.naver.com/',
        targetUrl,
      ],
      { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 },
    )

    const contentType = targetUrl.endsWith('.png')
      ? 'image/png'
      : targetUrl.endsWith('.webp')
        ? 'image/webp'
        : targetUrl.endsWith('.gif')
          ? 'image/gif'
          : 'image/jpeg'

    res.setHeader('Content-Type', contentType)
    res.setHeader('Cache-Control', 'public, max-age=3600')
    res.end(stdout)
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : String(error),
    })
  }
})

app.use(express.static(distDir))

app.get(/.*/, (_req, res) => {
  res.sendFile(path.join(distDir, 'index.html'))
})

const port = Number(process.env.PORT || '3008')
app.listen(port, '0.0.0.0', () => {
  console.log(`PT helper server listening on http://0.0.0.0:${port}`)
})



