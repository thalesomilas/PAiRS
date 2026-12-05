import { login } from './auth';

export function handleRequest(body: string): string {
  return login(body);
}
