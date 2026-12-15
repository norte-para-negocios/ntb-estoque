import { exigirMenuNovo } from '@/lib/recursos-dev'

// Menu por módulos + Central de cada módulo: desenvolvedores e lojas com menu_novo liberado (lib/recursos-dev.ts).
export default async function Layout({ children }: { children: React.ReactNode }) {
  await exigirMenuNovo()
  return children
}
