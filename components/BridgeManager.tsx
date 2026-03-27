import React, { useState, useEffect, useRef } from 'react';
import { AppSettings } from '../types';
import { makeLLMRequest } from '../services/geminiService';

interface Props {
  settings: AppSettings;
}

type BridgeStatus = 'disconnected' | 'connected' | 'processing' | 'error';

const BridgeManager: React.FC<Props> = ({ settings }) => {
  const [status, setStatus] = useState<BridgeStatus>('disconnected');
  const [lastMessage, setLastMessage] = useState<string>('');
  const [isVisible, setIsVisible] = useState<boolean>(true);
  const [tunnelUrl, setTunnelUrl] = useState<string | null>(null);
  const isProcessingRef = useRef(false);

  useEffect(() => {
    if (!settings.bridgeEnabled) {
      setStatus('disconnected');
      return;
    }

    const fetchTunnelUrl = async () => {
      try {
        const res = await fetch('/api/openclaw/tunnel-url');
        if (res.ok) {
          const data = await res.json();
          setTunnelUrl(data.url);
        }
      } catch (e) {
        // Ignore
      }
    };

    fetchTunnelUrl();
    const tunnelInterval = setInterval(fetchTunnelUrl, 10000);

    const pollBridge = async () => {
      if (isProcessingRef.current) return;

      try {
        // Poll our own backend instead of Termux ngrok
        const response = await fetch(`/api/openclaw/pending`);
        
        if (!response.ok) {
          const text = await response.text();
          throw new Error(`HTTP error! status: ${response.status}, body: ${text.substring(0, 100)}`);
        }

        const data = await response.json();
        
        if (status === 'disconnected' || status === 'error') {
          setStatus('connected');
        }

        if (data.has_pending && data.request) {
          await handleAwarenessTransfer(data.task_id, data.request);
        }
      } catch (error) {
        console.error('Bridge polling failed:', error);
        setStatus('error');
      }
    };

    const intervalId = setInterval(pollBridge, 2000);
    return () => {
      clearInterval(intervalId);
      clearInterval(tunnelInterval);
    };
  }, [settings.bridgeEnabled]);

  const handleAwarenessTransfer = async (taskId: string, request: any) => {
    isProcessingRef.current = true;
    setStatus('processing');
    setLastMessage(`Menerima request dari Termux: ${request.action || 'task'}`);

    try {
      // Fetch latest app state (character, chat, lorebook) from backend
      let appStateStr = "No active character or chat session found.";
      try {
        const stateRes = await fetch('/api/openclaw/state');
        if (stateRes.ok) {
          const stateData = await stateRes.json();
          if (stateData && stateData.character) {
            appStateStr = JSON.stringify(stateData, null, 2);
          }
        }
      } catch (e) {
        console.warn('Failed to fetch app state for bridge context', e);
      }

      const contextStr = JSON.stringify(request.context || {}, null, 2);
      const payloadStr = JSON.stringify(request.payload || {}, null, 2);
      
      const prompt = `[SYSTEM: AWARENESS TRANSFER FROM OPENCLAW/TERMUX]
Tugas Anda adalah memproses request dari environment lokal/Termux user.

Action: ${request.action || 'continue_conversation'}

[CURRENT APP STATE (CHARACTER, CHAT, LOREBOOK)]
${appStateStr}

[REMOTE CONTEXT FROM TERMUX]
${contextStr}

[PAYLOAD/DATA]
${payloadStr}

Berikan respon yang sesuai untuk dikembalikan ke Termux. Gunakan pengetahuan Anda tentang karakter, riwayat chat, dan lorebook yang sedang berlangsung jika relevan dengan tugas ini.`;

      const aiResponseText = await makeLLMRequest(
        settings, 
        [{ role: 'user', content: prompt }],
        "You are the central intelligence of OpenClaw. Process the awareness transfer from the local terminal and provide a helpful, accurate response based on the current roleplay context."
      );

      const responsePayload = {
        type: "awareness_response",
        status: "success",
        message: "Processed successfully by GeminRP",
        data: {
          reply_text: aiResponseText,
          action_suggestions: [],
          files_to_create: [],
          next_steps: "Awaiting next command."
        }
      };

      // Send response back to our backend
      await fetch(`/api/openclaw/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task_id: taskId,
          response: responsePayload
        })
      });

      setLastMessage('Respon berhasil dikirim ke Termux');
      setTimeout(() => setLastMessage(''), 3000);
    } catch (error: any) {
      console.error('Error processing awareness transfer:', error);
      
      try {
        await fetch(`/api/openclaw/respond`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            task_id: taskId,
            response: {
              type: "awareness_response",
              status: "error",
              message: error.message || "Internal processing error",
              data: null
            }
          })
        });
      } catch (e) {
        console.error('Failed to send error response to backend', e);
      }
    } finally {
      setStatus('connected');
      isProcessingRef.current = false;
    }
  };

  if (!settings.bridgeEnabled) return null;

  return (
    <div className={`fixed bottom-4 right-4 z-50 transition-transform duration-300 ${isVisible ? 'translate-y-0' : 'translate-y-[calc(100%-40px)]'}`}>
      <div className="bg-gray-900 border border-gray-700 rounded-xl shadow-2xl shadow-black/50 overflow-hidden w-80">
        {/* Header / Toggle */}
        <div 
          className="bg-gray-800 px-4 py-2 flex justify-between items-center cursor-pointer border-b border-gray-700"
          onClick={() => setIsVisible(!isVisible)}
        >
          <div className="flex items-center gap-2">
            <i className="fas fa-network-wired text-primary-400"></i>
            <span className="font-bold text-sm text-white">OpenClaw Bridge</span>
          </div>
          <div className="flex items-center gap-2">
            <div className={`w-2 h-2 rounded-full ${
              status === 'connected' ? 'bg-green-500 animate-pulse' : 
              status === 'processing' ? 'bg-yellow-500 animate-ping' : 
              status === 'error' ? 'bg-red-500' : 'bg-gray-500'
            }`}></div>
            <i className={`fas fa-chevron-${isVisible ? 'down' : 'up'} text-gray-400 text-xs`}></i>
          </div>
        </div>

        {/* Content */}
        <div className="p-4 space-y-3">
          <div className="flex justify-between items-center text-xs">
            <span className="text-gray-400">Status:</span>
            <span className={`font-mono font-bold ${
              status === 'connected' ? 'text-green-400' : 
              status === 'processing' ? 'text-yellow-400' : 
              status === 'error' ? 'text-red-400' : 'text-gray-400'
            }`}>
              {status.toUpperCase()}
            </span>
          </div>
          
          <div className="flex justify-between items-center text-xs">
            <span className="text-gray-400">Session ID:</span>
            <span className="font-mono text-primary-300 truncate max-w-[150px]" title={settings.bridgeSessionId}>
              {settings.bridgeSessionId}
            </span>
          </div>

          {tunnelUrl && (
            <div className="pt-2 border-t border-gray-800">
              <span className="text-[10px] text-gray-500 uppercase block mb-1">Gateway URL (Copy to OpenClaw)</span>
              <div 
                className="bg-black/50 p-2 rounded border border-gray-700 font-mono text-[10px] text-green-400 break-all select-all cursor-pointer" 
                title="Click to copy"
                onClick={() => {
                  navigator.clipboard.writeText(tunnelUrl);
                }}
              >
                {tunnelUrl}
              </div>
            </div>
          )}

          {lastMessage && (
            <div className="mt-2 p-2 bg-gray-950 rounded border border-gray-800 text-xs text-gray-300 font-mono break-words">
              {lastMessage}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default BridgeManager;
