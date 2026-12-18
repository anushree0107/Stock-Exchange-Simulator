import { WebSocketServer } from "ws";
import { UserManager } from "./UserManager";

const PORT = Number(process.env.WS_PORT || 3001);
const wss = new WebSocketServer({ port: PORT });

wss.on("connection", (ws: any) => {
  ws.isAlive = true;
  ws.on("pong", () => {
    ws.isAlive = true;
  });
  UserManager.getInstance().addUser(ws);
});

// Heartbeat sweep to terminate broken/half-open TCP connections
const heartbeat = setInterval(() => {
  wss.clients.forEach((ws: any) => {
    if (ws.isAlive === false) {
      return ws.terminate();
    }
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

wss.on("close", () => {
  clearInterval(heartbeat);
});

console.log(`[ws] WebSocket server listening on port ${PORT}`);
