import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

describe('supertest server', () => {
  it('listens on 127.0.0.1, not the wildcard address', async () => {
    const app = express();
    app.get('/', (req, res) => {
      res.send(req.socket.localAddress);
    });

    const res = await request(app).get('/');

    // A wildcard server reports `::ffff:127.0.0.1` here.
    expect(res.text).toBe('127.0.0.1');
  });
});
