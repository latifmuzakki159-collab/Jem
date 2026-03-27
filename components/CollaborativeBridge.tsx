import React, { useState, useEffect, useRef } from 'react';
import { AppSettings, Character, Message } from '../types';

interface Props {
  settings: AppSettings;
  character: Character;
  messages: Message[];
  onInjectDirection: (direction: string) => void;
  onInjectUserMessage: (message: string) => void;
  lastCharacterMessage: Message | null;
  lastSync: number | null;
}

const CollaborativeBridge: React.FC<Props> = ({ settings, character, messages, onInjectDirection, onInjectUserMessage, lastCharacterMessage, lastSync }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [command, setCommand] = useState('');
  const [status, setStatus] = useState<'idle' | 'polling' | 'received'>('idle');
  const [lastNotificationId, setLastNotificationId] = useState<string>('');
  const [terminalLogs, setTerminalLogs] = useState<any[]>([]);
  const [isSending, setIsSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Auto-notification when character replies (Bridge Mode)
  useEffect(() => {
    if (!settings.bridgeEnabled || !lastCharacterMessage) return;
    
    if (lastCharacterMessage.id !== lastNotificationId && lastCharacterMessage.role === 'model') {
      setLastNotificationId(lastCharacterMessage.id);
      
      // Notify OpenClaw that character replied, including the actual text and full context
      const notifyBridge = async () => {
        try {
          await fetch(`/api/openclaw/collab-notify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ 
              session_id: settings.bridgeSessionId, 
              event: 'character_replied',
              character: {
                name: character.name,
                description: character.description,
                personality: character.personality,
                scenario: character.scenario,
                lorebook: character.lorebook
              },
              messages: messages.map(m => ({
                role: m.role,
                content: m.candidates?.[m.currentIndex || 0] || m.content
              })),
              timestamp: lastCharacterMessage.timestamp,
              reply_text: lastCharacterMessage.content // Send the actual text back!
            })
          });
        } catch (e) {
          // Ignore notification errors
        }
      };
      notifyBridge();
    }
  }, [lastCharacterMessage, settings, lastNotificationId, character.name, messages, character.description, character.personality, character.scenario, character.lorebook]);

  const onInjectUserMessageRef = React.useRef(onInjectUserMessage);

  useEffect(() => {
    onInjectUserMessageRef.current = onInjectUserMessage;
  }, [onInjectUserMessage]);

  // Polling for terminal logs and remote user messages
  useEffect(() => {
    if (!settings.bridgeEnabled) return;
    
    const pollBridge = async () => {
      try {
        // 1. Poll for Terminal Logs from OpenClaw
        const logsRes = await fetch('/api/openclaw/ui/logs');
        if (logsRes.ok) {
          const logsData = await logsRes.json();
          setTerminalLogs(logsData.logs || []);
        }

        // 2. Poll for collaborative messages (Remote User)
        const collabRes = await fetch(`/api/openclaw/poll-collab?session_id=${settings.bridgeSessionId}`);
        if (collabRes.ok) {
          const data = await collabRes.json();
          if (data.has_collab) {
            const payload = data.data || {};
            const userMessage = payload.user_message || payload.message || payload.content || payload.text;
            if (userMessage) {
              setStatus('received');
              onInjectUserMessageRef.current(userMessage);
              setTimeout(() => setStatus('idle'), 3000);
            }
          }
        }
      } catch (e) {
        // Ignore polling errors
      }
    };

    const intervalId = setInterval(pollBridge, 2000);
    return () => clearInterval(intervalId);
  }, [settings.bridgeEnabled, settings.bridgeSessionId]);

  // Auto-scroll terminal
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [terminalLogs]);

  const handleSendCommand = async () => {
    if (!command.trim() || isSending) return;
    
    setIsSending(true);
    // Add local log immediately
    setTerminalLogs(prev => [...prev, { type: 'input', content: command, timestamp: Date.now() }]);
    
    try {
      await fetch('/api/openclaw/ui/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: command.trim() })
      });
      setCommand('');
    } catch (e) {
      setTerminalLogs(prev => [...prev, { type: 'error', content: 'Gagal mengirim perintah ke server.', timestamp: Date.now() }]);
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div className="absolute top-20 right-6 z-40">
      <button 
        onClick={() => setIsOpen(!isOpen)} 
        className={`w-12 h-12 rounded-full shadow-lg flex items-center justify-center transition-all ${status === 'received' ? 'bg-green-500 animate-pulse' : 'bg-purple-600 hover:bg-purple-500'} text-white`}
        title="OpenClaw Bridge Monitor"
      >
        <i className="fas fa-terminal text-xl"></i>
      </button>

      {isOpen && (
        <div className="absolute top-14 right-0 w-96 bg-gray-900 border border-purple-500/50 rounded-xl shadow-2xl overflow-hidden animate-fade-in flex flex-col h-[500px]">
          <div className="bg-purple-900/30 px-4 py-3 border-b border-purple-500/30 flex justify-between items-center shrink-0">
            <h3 className="text-sm font-bold text-purple-400"><i className="fas fa-network-wired mr-2"></i> OpenClaw Monitor</h3>
            <div className="flex items-center gap-3">
              <button onClick={() => setTerminalLogs([])} className="text-gray-500 hover:text-white text-xs" title="Clear Terminal"><i className="fas fa-ban"></i></button>
              <button onClick={() => setIsOpen(false)} className="text-gray-400 hover:text-white"><i className="fas fa-times"></i></button>
            </div>
          </div>
          
          {/* Terminal Output */}
          <div 
            ref={scrollRef}
            className="flex-1 overflow-y-auto p-4 font-mono text-xs space-y-2 bg-black/40 custom-scrollbar"
          >
            {terminalLogs.length === 0 ? (
              <div className="space-y-4">
                <div className="text-gray-600 italic">Menunggu output dari OpenClaw...</div>
                <div className="bg-blue-900/20 border border-blue-500/30 p-3 rounded-lg text-[10px] text-blue-300">
                  <p className="font-bold mb-1 uppercase tracking-wider">💡 Tip Koneksi:</p>
                  <p>Agar perintah dari sini sampai ke OpenClaw di Termux, pastikan skrip Termux Anda melakukan polling ke:</p>
                  <code className="block bg-black/50 p-1 mt-1 text-green-400">/api/openclaw/ui/pending</code>
                  <p className="mt-2 text-gray-400">Gunakan token gateway Anda untuk autentikasi jika diperlukan oleh skrip Anda.</p>
                </div>
              </div>
            ) : (
              terminalLogs.map((log, i) => (
                <div key={i} className={`break-words ${
                  log.type === 'input' ? 'text-blue-400' : 
                  log.type === 'output' ? 'text-green-400' : 
                  log.type === 'error' ? 'text-red-400' : 
                  'text-gray-300'
                }`}>
                  <span className="text-gray-600 mr-2">[{new Date(log.timestamp).toLocaleTimeString([], { hour12: false })}]</span>
                  {log.type === 'input' && <span className="mr-1">$</span>}
                  {log.content}
                </div>
              ))
            )}
          </div>

          {/* Command Input */}
          <div className="p-3 bg-gray-950 border-t border-gray-800 shrink-0">
            <div className="relative">
              <input 
                type="text"
                value={command}
                onChange={e => setCommand(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleSendCommand()}
                className="w-full bg-gray-900 border border-gray-700 rounded-lg py-2 pl-3 pr-10 text-sm text-white focus:ring-1 focus:ring-purple-500 outline-none"
                placeholder="Ketik perintah ke OpenClaw..."
                disabled={isSending}
              />
              <button 
                onClick={handleSendCommand}
                disabled={!command.trim() || isSending}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-purple-500 hover:text-purple-400 disabled:text-gray-600"
              >
                {isSending ? <i className="fas fa-spinner animate-spin"></i> : <i className="fas fa-paper-plane"></i>}
              </button>
            </div>
          </div>
          
          {settings.bridgeEnabled && (
            <div className="px-4 py-2 bg-gray-900 border-t border-gray-800 flex items-center justify-between text-[10px]">
              <div className="flex items-center gap-2">
                <span className="text-gray-500 uppercase tracking-tighter">Bridge Active</span>
                {lastSync && (
                  <span className="text-green-500 flex items-center gap-1">
                    <i className="fas fa-sync-alt text-[8px] animate-spin-slow"></i>
                    Synced {new Date(lastSync).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                  </span>
                )}
              </div>
              <span className="text-purple-400 font-mono">{settings.bridgeSessionId.substring(0, 12)}...</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default CollaborativeBridge;
