import { listen } from '../../src/listener.ts';

const { pid } = process;
const [signal, as] = process.argv.slice(2);
if (as === 'process-1') {
  Object.defineProperty(process, 'pid', { value: 1 });
}
await listen(process.env, () => Promise.resolve(() => new Response()));
// Like a model request, this keeps the process alive even after the last browser leaves.
setTimeout(() => (process.exitCode = 1), 2000);
process.kill(pid, signal === 'SIGINT' ? 'SIGINT' : 'SIGTERM');
