import { Injectable } from '@nestjs/common';
import type { Channel } from 'amqplib';
import {
  MESSAGE_QUEUE_EXCHANGE,
  MESSAGE_QUEUE_BINDINGS,
} from './message-queue.constants';

@Injectable()
export class RabbitMqTopologyService {
  async declare(channel: Channel): Promise<void> {
    await channel.assertExchange(MESSAGE_QUEUE_EXCHANGE, 'topic', {
      durable: true,
    });
    for (const [queue, keys] of MESSAGE_QUEUE_BINDINGS) {
      // Preserve existing queue arguments during upgrades with queued messages.
      await channel.assertQueue(queue, { durable: true });
      await channel.assertQueue(`${queue}.dead`, { durable: true });
      for (const key of keys) {
        await channel.bindQueue(queue, MESSAGE_QUEUE_EXCHANGE, key);
        await channel.bindQueue(
          `${queue}.dead`,
          MESSAGE_QUEUE_EXCHANGE,
          `${key}.dead`,
        );
      }
    }
  }
}
