import type { FastifyReply, FastifyRequest } from 'fastify';
import type { EndpointId, Role } from '@qrmenu/shared';
import type { CustomerTokenPayload } from '../auth.js';
import type { Ctx } from '../context.js';
import type { SessionRow, TableRow } from '../repo/tables.js';

export interface StaffAuth {
  id: string;
  name: string;
  role: Role;
  exp: number;
  pinIsDefault: boolean;
}

export interface CustomerAuth {
  table: TableRow;
  /** the session this phone belongs to (null = table had no session when the phone joined) */
  session: SessionRow | null;
  payload: CustomerTokenPayload;
}

export interface HandlerArgs {
  ctx: Ctx;
  req: FastifyRequest;
  reply: FastifyReply;
  params: Record<string, string>;
  // validated by the endpoint's zod schema before the handler runs
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  query: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  staff: StaffAuth | null;
  customer: CustomerAuth | null;
  /** X-Device-Id of the phone (or ip:<address> when missing) */
  deviceId: string;
  ip: string;
}

export type Handler = (a: HandlerArgs) => unknown | Promise<unknown>;
export type HandlerMap = Partial<Record<EndpointId, Handler>>;

export function requireStaff(a: HandlerArgs): StaffAuth {
  if (!a.staff) throw new Error('staff auth missing');
  return a.staff;
}

export function requireCustomer(a: HandlerArgs): CustomerAuth {
  if (!a.customer) throw new Error('customer auth missing');
  return a.customer;
}
