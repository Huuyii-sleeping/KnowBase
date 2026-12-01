import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { Response } from 'express';
import { AnswerController } from './answer.controller';
import { AnswerService } from './answer.service';

function fixture() {
  const response = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableFinished: false,
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
  });
  const answer = vi.fn();
  const controller = new AnswerController({
    answer,
  } as unknown as AnswerService);
  const invoke = () =>
    controller.answer(
      { question: 'question', topK: 5 },
      undefined!,
      response as unknown as Response,
    );
  return { response, answer, invoke };
}

describe('answer HTTP cancellation lifecycle', () => {
  it('does not cancel a normally finished response and detaches close listeners', async () => {
    const f = fixture();
    let signal!: AbortSignal;
    f.answer.mockImplementation(async (_q, _u, _id, received) => {
      signal = received;
      f.response.writableFinished = true;
      f.response.emit('close');
      return 'ok';
    });
    expect(await f.invoke()).toBe('ok');
    expect(signal.aborted).toBe(false);
    expect(f.response.listenerCount('close')).toBe(0);
    expect(f.response.setHeader).toHaveBeenCalledWith(
      'X-Request-Id',
      expect.any(String),
    );
  });

  it('sends through the guarded publication callback rather than Nest automatic serialization', async () => {
    const f = fixture();
    f.answer.mockImplementation(async (_q, _u, _id, _signal, publish) => {
      publish({ status: 'answered', answer: 'ok' });
    });
    await f.invoke();
    expect(f.response.status).toHaveBeenCalledWith(201);
    expect(f.response.json).toHaveBeenCalledWith({
      status: 'answered',
      answer: 'ok',
    });
  });

  it('cancels an unfinished response and detaches listeners on failure', async () => {
    const f = fixture();
    f.answer.mockImplementation(async (_q, _u, _id, signal: AbortSignal) => {
      f.response.emit('close');
      expect(signal.aborted).toBe(true);
      throw new Error('cancelled fixture');
    });
    await expect(f.invoke()).rejects.toThrow('cancelled fixture');
    expect(f.response.listenerCount('close')).toBe(0);
  });

  it('passes an already disconnected response as cancelled', async () => {
    const f = fixture();
    f.response.destroyed = true;
    f.answer.mockImplementation(
      async (_q, _u, _id, signal: AbortSignal) => signal.aborted,
    );
    expect(await f.invoke()).toBe(true);
    expect(f.response.listenerCount('close')).toBe(0);
  });
});
