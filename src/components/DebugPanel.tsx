import React from 'react';
import { useDebugStore } from '../lib/debugStore';

export function DebugPanel() {
  const { logs, clearLogs } = useDebugStore();

  if (logs.length === 0) {
    return (
      <div className="p-4 text-center text-gray-500">
        Nenhum log registrado ainda. Tente cadastrar uma despesa.
      </div>
    );
  }

  return (
    <div className="p-4 flex flex-col h-full overflow-hidden">
      <div className="flex justify-between items-center mb-4">
        <h2 className="text-lg font-semibold text-gray-800">Logs de Integração (API Proxy)</h2>
        <button
          onClick={clearLogs}
          className="px-3 py-1 bg-red-100 text-red-700 hover:bg-red-200 rounded text-sm"
        >
          Limpar Logs
        </button>
      </div>
      
      <div className="flex-1 overflow-y-auto space-y-4">
        {logs.map((log) => (
          <div key={log.id} className="bg-white border border-gray-200 rounded-lg p-4 shadow-sm">
            <div className="flex justify-between items-start mb-2">
              <div>
                <span className="inline-block px-2 py-1 bg-gray-100 text-gray-700 text-xs font-mono rounded mr-2">
                  {log.method}
                </span>
                <span className="text-sm font-medium text-gray-800 break-all">{log.url}</span>
              </div>
              <div className="text-xs text-gray-500">
                {new Date(log.timestamp).toLocaleTimeString()}
              </div>
            </div>
            
            {log.responseStatus && (
              <div className="mb-2">
                <span className={`inline-block px-2 py-1 text-xs font-semibold rounded ${
                  log.responseStatus >= 200 && log.responseStatus < 300 
                    ? 'bg-green-100 text-green-700' 
                    : 'bg-red-100 text-red-700'
                }`}>
                  Status {log.responseStatus}
                </span>
              </div>
            )}
            
            {log.error && (
              <div className="mb-3 p-2 bg-red-50 text-red-700 text-xs rounded border border-red-100">
                <strong className="block mb-1">Erro de Conexão:</strong>
                {log.error}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <h3 className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-1">Request Body</h3>
                <pre className="bg-gray-50 p-2 rounded text-xs text-gray-700 overflow-x-auto whitespace-pre-wrap border border-gray-100 max-h-48 overflow-y-auto">
                  {typeof log.requestBody === 'object' ? JSON.stringify(log.requestBody, null, 2) : String(log.requestBody)}
                </pre>
              </div>
              <div>
                <h3 className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-1">Response Body</h3>
                <pre className="bg-gray-50 p-2 rounded text-xs text-gray-700 overflow-x-auto whitespace-pre-wrap border border-gray-100 max-h-48 overflow-y-auto">
                  {(() => {
                    if (!log.responseBody) return 'No response data';
                    try {
                      // Try to format if it's JSON string
                      if (typeof log.responseBody === 'string') {
                        const parsed = JSON.parse(log.responseBody);
                        return JSON.stringify(parsed, null, 2);
                      }
                      return JSON.stringify(log.responseBody, null, 2);
                    } catch {
                      return String(log.responseBody);
                    }
                  })()}
                </pre>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
