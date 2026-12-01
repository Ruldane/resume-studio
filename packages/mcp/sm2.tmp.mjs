import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const B = 'http://127.0.0.1:3000';
const tok = execFileSync('powershell.exe', ['-NoProfile', '-Command', '[Environment]::GetEnvironmentVariable("RESUME_STUDIO_MCP_TOKEN","User")']).toString().trim();
const client = new Client({ name: 'smoke', version: '1' });
await client.connect(new StreamableHTTPClientTransport(new URL(B + '/api/mcp'), { requestInit: { headers: { authorization: `Bearer ${tok}` } } }));
const parse = (res) => { const t = res.content?.find((c) => c.type === 'text')?.text ?? ''; if (res.isError) return 'ERROR ' + t.slice(0, 300); try { return JSON.parse(t); } catch { return t.slice(0, 300); } };
const tool = async (name, args) => parse(await client.callTool({ name, arguments: args }));
console.log('tools:', (await client.listTools()).tools.map((t) => t.name).join(', '));
const c = await tool('create_candidate', { displayName: 'MCP Smoke (SYNTHETIC)', headline: 'Fictional test candidate' });
const cid = c.id ?? c.candidate?.id; console.log('create_candidate', cid ?? c);
const p = await tool('get_profile', { candidateId: cid });
console.log('get_profile keys', typeof p === 'string' ? p : Object.keys(p).join(','));
const schema = (await client.listTools()).tools.find((t) => t.name === 'update_profile').inputSchema;
console.log('update_profile sections:', Object.keys(schema.properties.sections?.properties ?? {}).join(','));
const u = await tool('update_profile', { candidateId: cid, revision: p.revision ?? 0,
  header: { about: 'Synthetic profile created through MCP.' },
  sections: { skills: { upsert: [{ name: 'LangChain' }] },
    experience: { upsert: [{ company: 'Contoso (fictional)', title: 'AI Engineer', start: '2023-03', current: true, bullets: ['Built retrieval pipelines'] }] } } });
console.log('update_profile', typeof u === 'string' ? u : JSON.stringify(u).slice(0, 300));
await client.close();
console.log('CID', cid);
