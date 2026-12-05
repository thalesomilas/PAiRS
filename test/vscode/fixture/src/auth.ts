export function checkPassword(password: string): boolean {
  return password.length > 7;
}

export function login(password: string): boolean {
  return checkPassword(password);
}
