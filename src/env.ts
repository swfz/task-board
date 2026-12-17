/** Vault のルート。既定値は持たず、未設定なら使い方を出して終了する（`.env` か環境変数で渡す） */
export function vaultRoot(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.OBSIDIAN_VAULT;
  if (!root) {
    console.error(
      'OBSIDIAN_VAULT が未設定です。.env（.env.example を参照）か環境変数で Vault のルートを指定してください',
    );
    process.exit(2);
  }
  return root;
}
