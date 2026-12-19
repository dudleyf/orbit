// Loaded by the Vitest fork pool before Vitest replaces process.exit in its executor.
const { errorMonitor } = require('node:events')

// child_process.fork defaults to the caller's execArgv. Keep the preload in the pool's own forks.
const preloadIndex = process.execArgv.indexOf(`--require=${__filename}`)
if (preloadIndex !== -1) process.execArgv.splice(preloadIndex, 1)

// Once the parent IPC is lost, Vitest tries to report failed RPC sends through the same channel.
// Each report produces another error and the orphaned worker can run out of memory.
const exit = process.exit.bind(process)
const stop = () => exit(1)
process.once('disconnect', stop)
process.on(errorMonitor, (error) => {
  // A send can fail before Node has read EOF and emitted 'disconnect'.
  if (error?.code === 'EPIPE' || error?.code === 'ERR_IPC_CHANNEL_CLOSED') stop()
})
