import net from 'node:net';

// A port the operating system says is free, so a check never fights another process (or a fixed or random port in the range that
// outgoing connections also draw from) for the one it wants.
export const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});
