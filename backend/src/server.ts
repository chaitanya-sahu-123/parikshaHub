import { createApp } from './app.js'

export { createApp } from './app.js'

if (require.main === module) {
  createApp().then(({ app }) => {
    const port = Number(process.env.PORT || 3000)
    const server = app.listen(port, '127.0.0.1', () => {
      console.log(`ParikshaHub MVP is available at http://127.0.0.1:${port}`)
    })
    server.on('error', (error: NodeJS.ErrnoException) => {
      console.error('Unable to start ParikshaHub:', error.message)
      process.exitCode = 1
    })
  }).catch((error: unknown) => {
    console.error('Unable to start ParikshaHub:', error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
