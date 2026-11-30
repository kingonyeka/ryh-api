import express from 'express';
import request from 'supertest';
import { cors } from './cors';

const app = express();
app.use(cors({ allowedOrigins: ['https://app.example.com'] }));
app.get('/x', (_req, res) => {
  res.json({ ok: true });
});

describe('cors', () => {
  it('allows a listed origin with credentials', async () => {
    const res = await request(app).get('/x').set('origin', 'https://app.example.com');
    expect(res.headers['access-control-allow-origin']).toBe('https://app.example.com');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect(res.headers.vary).toMatch(/Origin/);
  });

  it('sends no CORS headers to other origins', async () => {
    const res = await request(app).get('/x').set('origin', 'https://evil.example.com');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('answers preflight requests for listed origins only', async () => {
    const ok = await request(app).options('/x').set('origin', 'https://app.example.com');
    expect(ok.status).toBe(204);
    expect(ok.headers['access-control-allow-methods']).toContain('POST');
    expect(ok.headers['access-control-allow-headers']).toContain('Authorization');

    const blocked = await request(app).options('/x').set('origin', 'https://evil.example.com');
    expect(blocked.status).toBe(204);
    expect(blocked.headers['access-control-allow-methods']).toBeUndefined();
  });

  it('can leave out the credentials header', async () => {
    const plain = express();
    plain.use(cors({ allowedOrigins: ['https://a.com'], credentials: false }));
    plain.get('/x', (_req, res) => {
      res.end();
    });
    const res = await request(plain).get('/x').set('origin', 'https://a.com');
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
  });
});
