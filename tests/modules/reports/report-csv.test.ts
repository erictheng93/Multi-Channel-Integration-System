import { describe, expect, it } from 'vitest';
import type { Bindings } from '@/types';
import { ReportGeneratorService } from '@modules/reports/services/report-generator-service';

const service = new ReportGeneratorService({} as Bindings);
const csv = (data: unknown) =>
  service.serializeReport({ reportInfo: { title: '客服報表', type: 'agent_performance', generatedAt: 'now', parameters: {} }, data }, 'csv');

describe('report CSV export', () => {
  it('writes counts and per-agent rows, escaped, with a BOM for Excel', () => {
    const out = csv({ totalAgents: 1, agentMetrics: [{ agentName: '=王小明', messagesHandled: 5 }] });

    expect(out.startsWith('\uFEFF')).toBe(true);
    expect(out).toContain('"totalAgents",1');
    expect(out).toContain('agentMetrics\n"agentName","messagesHandled"\n"\'=王小明",5');
  });

  it('writes the message type breakdown', () => {
    const out = csv({ summary: { totalMessages: 2 }, messagesByType: [{ total: 2, messageType: 'text' }] });

    expect(out).toContain('"totalMessages",2');
    expect(out).toContain('messagesByType\n"total","messageType"\n2,"text"');
  });
});
