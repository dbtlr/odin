import { listen } from '../../src/listener.ts';

await listen(process.env, () => Promise.resolve(() => new Response()));
// Like a model request, this keeps the process alive even after the last browser leaves.
setTimeout(() => (process.exitCode = 1), 2000);
process.kill(process.pid, process.argv[2] === 'SIGINT' ? 'SIGINT' : 'SIGTERM');
