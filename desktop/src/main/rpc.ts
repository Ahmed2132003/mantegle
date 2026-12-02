import { RPC_METHODS } from '../shared/ipc';
import type { RpcMethodName, RpcMethods } from '../shared/ipc';

export type { RpcMethodName, RpcMethods } from '../shared/ipc';

/** Anything that can send one request (SidecarManager satisfies this). */
export interface RpcTransport {
  request(method: string, params?: object, timeoutMs?: number): Promise<unknown>;
}

/** One function per docs/RPC.md method, with the exact param and result field names. */
export type RpcClient = {
  [M in RpcMethodName]: (params: RpcMethods[M]['params']) => Promise<RpcMethods[M]['result']>;
};

export function createRpcClient(transport: RpcTransport): RpcClient {
  const client: Record<string, (params?: object) => Promise<unknown>> = {};
  for (const method of RPC_METHODS) {
    client[method] = (params) => transport.request(method, params);
  }
  return client as unknown as RpcClient;
}
