import express from "express";
import cors from "cors";
import path from "path";
import { spawn } from "child_process";

const app = express();
const PORT = 3000;

// In-memory logs for debugging
const appLogs: string[] = [];
const addLog = (msg: string) => {
  const time = new Date().toISOString().split('T')[1].split('.')[0];
  appLogs.unshift(`[${time}] ${msg}`);
  if (appLogs.length > 50) appLogs.pop();
  console.log(msg);
};

app.use(cors());

// Log all incoming requests before body parsing
app.use((req, res, next) => {
  addLog(`${req.method} ${req.url}`);
  next();
});

app.use(express.json({ 
  type: ['application/json', 'text/plain', '*/*'],
  limit: '50mb' 
}));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Endpoint to view logs
app.get("/api/openclaw/logs", (req, res) => {
  res.json({ logs: appLogs });
});

// Simple ping endpoint to test connection
app.all("/api/openclaw/ping", (req, res) => {
  res.json({ status: "ok", message: "Pong from GeminiRP Bridge!" });
});

// --- OPENCLAW RELAY SERVER ---

// Store pending requests from Termux
interface PendingRequest {
  id: string;
  data: any;
  res: express.Response; // The held connection to Termux
  timestamp: number;
}

const pendingRequests: Map<string, PendingRequest> = new Map();

// Store collaborative directions/messages from Termux to React
const pendingCollab: any[] = [];

// UI Commands to OpenClaw
const uiCommands: any[] = [];
const uiCommandResults: Map<string, any> = new Map();
const openClawTerminalLogs: any[] = [];

// OpenClaw Local Gateway Config (Provided by User)
let openClawGatewayConfig = {
  port: 18789,
  mode: "local",
  bind: "loopback",
  auth: {
    mode: "token",
    token: "661bcb604a24def46040b98d9003f279d5e3096d0a73c4c4"
  }
};

// Store the latest state from React
let latestState: any = null;

// Store the active tunnel URL
let activeTunnelUrl: string | null = null;

// 1. Termux sends a request here (Holds connection open)
app.post("/api/openclaw", (req, res) => {
  const taskId = Math.random().toString(36).substring(2, 15);
  
  const timeoutId = setTimeout(() => {
    if (pendingRequests.has(taskId)) {
      const pending = pendingRequests.get(taskId);
      pending?.res.status(504).json({
        status: "error",
        message: "Timeout: GeminiRP web app did not respond in time. Make sure the web app is open."
      });
      pendingRequests.delete(taskId);
    }
  }, 60000);

  pendingRequests.set(taskId, {
    id: taskId,
    data: req.body,
    res,
    timestamp: Date.now()
  });
});

// 2. React App polls this to get pending requests
app.get("/api/openclaw/pending", (req, res) => {
  const now = Date.now();
  for (const [id, reqObj] of pendingRequests.entries()) {
    if (now - reqObj.timestamp > 65000) {
      pendingRequests.delete(id);
    }
  }

  const pending = Array.from(pendingRequests.values())[0];
  
  if (pending) {
    res.json({
      has_pending: true,
      task_id: pending.id,
      request: pending.data
    });
  } else {
    res.json({ has_pending: false });
  }
});

// 3. React App sends the Gemini response here
app.post("/api/openclaw/respond", (req, res) => {
  const { task_id, response } = req.body;

  if (!task_id || !pendingRequests.has(task_id)) {
    return res.status(404).json({ error: "Task not found or already completed" });
  }

  const pending = pendingRequests.get(task_id);
  pending?.res.json(response);
  pendingRequests.delete(task_id);

  res.json({ success: true });
});

// --- UI COMMANDS & TERMINAL LOGS ---

// React sends a command to OpenClaw
app.post("/api/openclaw/ui/command", (req, res) => {
  const commandId = `cmd-${Math.random().toString(36).substring(2, 9)}`;
  const command = {
    id: commandId,
    text: req.body.command,
    timestamp: Date.now()
  };
  uiCommands.push(command);
  addLog(`[UI-CMD] New command for OpenClaw: ${command.text}`);
  res.json({ success: true, command_id: commandId });
});

// Termux polls for commands from the UI
app.get("/api/openclaw/ui/pending", (req, res) => {
  if (uiCommands.length > 0) {
    const cmd = uiCommands.shift();
    res.json({ has_command: true, command: cmd });
  } else {
    res.json({ has_command: false });
  }
});

// Termux sends back the result of a UI command
app.post("/api/openclaw/ui/respond", (req, res) => {
  const { command_id, result } = req.body;
  uiCommandResults.set(command_id, result);
  
  // Also add to terminal logs for display
  openClawTerminalLogs.push({
    type: 'output',
    content: result,
    timestamp: Date.now(),
    command_id
  });
  
  res.json({ success: true });
});

// Termux sends general logs/output to be displayed in the UI
app.post("/api/openclaw/ui/log", (req, res) => {
  const logEntry = {
    type: req.body.type || 'info',
    content: req.body.content,
    timestamp: Date.now()
  };
  openClawTerminalLogs.push(logEntry);
  if (openClawTerminalLogs.length > 100) openClawTerminalLogs.shift();
  res.json({ success: true });
});

// React polls for terminal logs
app.get("/api/openclaw/ui/logs", (req, res) => {
  res.json({ logs: openClawTerminalLogs });
});

// React polls for a specific command result
app.get("/api/openclaw/ui/result/:id", (req, res) => {
  const id = req.params.id;
  if (uiCommandResults.has(id)) {
    const result = uiCommandResults.get(id);
    // We don't delete immediately so React can pick it up
    res.json({ has_result: true, result });
  } else {
    res.json({ has_result: false });
  }
});

// Get OpenClaw Gateway Config
app.get("/api/openclaw/gateway-config", (req, res) => {
  res.json(openClawGatewayConfig);
});

// --- COLLAB & SYNC ENDPOINTS ---

// Store the latest notification from React
let latestNotification: any = null;

// React App syncs state here
app.post("/api/openclaw/sync-state", (req, res) => {
  latestState = {
    ...req.body,
    server_timestamp: Date.now()
  };
  // addLog(`[SYNC] State updated for session: ${req.body.session_id || 'unknown'}`);
  res.json({ success: true, timestamp: latestState.server_timestamp });
});

// Termux can get the latest state here
app.all("/api/openclaw/state", (req, res) => {
  const stateSize = JSON.stringify(latestState || {}).length;
  // addLog(`[STATE] Request from ${req.ip}. Size: ${stateSize} bytes`);
  res.json(latestState || { status: "empty", message: "No state synced yet. Open the web app and enable bridge." });
});

// React App notifies when character replies
app.post("/api/openclaw/collab-notify", (req, res) => {
  latestNotification = req.body;
  addLog(`[NOTIFY] Character replied: ${req.body.character?.name || 'unknown'}`);
  res.json({ success: true });
});

// Termux can poll for the latest notification
app.get("/api/openclaw/notifications", (req, res) => {
  res.json(latestNotification || { event: 'none' });
  // Optional: clear after read? No, let OpenClaw handle it via timestamps
});

// Termux sends a collaborative message/direction here
app.post("/api/openclaw/send-collab", (req, res) => {
  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch (e) {
      console.error("Failed to parse collab body string:", e);
    }
  } else if (typeof body === 'object' && Object.keys(body).length === 1) {
    const key = Object.keys(body)[0];
    if (key.startsWith('{') && key.endsWith('}')) {
      try {
        body = JSON.parse(key);
      } catch (e) {
        console.error("Failed to parse collab body from key:", e);
      }
    }
  }
  
  pendingCollab.push(body);
  res.json({ success: true, message: "Collab message queued for React app" });
});

// React App polls for collaborative messages here
app.get("/api/openclaw/poll-collab", (req, res) => {
  if (pendingCollab.length > 0) {
    const nextCollab = pendingCollab.shift();
    res.json({
      has_collab: true,
      data: nextCollab
    });
  } else {
    res.json({ has_collab: false });
  }
});

// Get the active tunnel URL
app.get("/api/openclaw/tunnel-url", (req, res) => {
  res.json({ url: activeTunnelUrl });
});

// --- VITE MIDDLEWARE ---
async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*all', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", async () => {
    console.log(`Server running on http://localhost:${PORT}`);
    
    // Start Cloudflare Quick Tunnel to bypass AI Studio proxy
    try {
      console.log('Starting Cloudflare Tunnel via cloudflared CLI...');
      const tunnelProcess = spawn('./node_modules/.bin/cloudflared', ['tunnel', '--no-autoupdate', '--edge-ip-version', '4', '--protocol', 'http2', '--url', `http://127.0.0.1:${PORT}`]);
      
      tunnelProcess.stdout.on('data', (data) => {
        addLog(`[CLOUDFLARED STDOUT] ${data.toString()}`);
      });

      tunnelProcess.stderr.on('data', (data) => {
        const output = data.toString();
        
        // Filter out the benign ping_group_range warning as it confuses users and can't be fixed in Cloud Run
        if (output.includes('ping_group_range') || output.includes('no such file or directory')) {
          return;
        }

        addLog(`[CLOUDFLARED STDERR] ${output}`);
        // Cloudflare tunnel outputs URL to stderr
        const match = output.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
        if (match && activeTunnelUrl !== match[0]) {
          activeTunnelUrl = match[0];
          addLog(`Cloudflare Tunnel running at: ${activeTunnelUrl}`);
        }
      });
      
      tunnelProcess.on('close', (code) => {
        console.log(`Cloudflare Tunnel process exited with code ${code}`);
        activeTunnelUrl = null;
      });
      
      tunnelProcess.on('error', (err) => {
        console.error('Failed to start Cloudflare Tunnel process:', err);
      });
    } catch (err) {
      console.error('Failed to start Cloudflare Tunnel:', err);
    }
  });
}

startServer();
