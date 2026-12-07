import type { Metadata } from "next";
import "./globals.css";
import { AppShell } from "@/components/app-shell";
import { AvisoAtualizacao, FaixaAtualizacao, TelaAtualizacao } from "@/components/atualizacao/janela-atualizacao";
import { avaliarAtualizacao } from "@/lib/atualizacao";
import { avaliacaoDemoDoCookie } from "@/lib/atualizacao-demo";
import { ensureProfile, getGlobalStats } from "@/lib/data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: {
    default: "Programming Wizard — domine engenharia de software",
    template: "%s · Programming Wizard",
  },
  description:
    "Trilha local de estudos para se tornar engenheiro sênior: Java, estruturas de dados, algoritmos, backend, Kafka e system design.",
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // O gate vem antes de qualquer consulta ao Prisma: com o banco fora ou o esquema desatualizado, `ensureProfile` e
  // `getGlobalStats` quebrariam a página inteira. (A demonstração só existe em desenvolvimento.)
  const atualizacao = (await avaliacaoDemoDoCookie()) ?? (await avaliarAtualizacao());
  if (atualizacao.modo === "bloqueia") {
    return (
      <html lang="pt-BR" className="dark">
        <body className="min-h-screen font-sans antialiased">
          <TelaAtualizacao avaliacao={atualizacao} />
        </body>
      </html>
    );
  }

  const [profile, stats] = await Promise.all([ensureProfile(), getGlobalStats()]);
  return (
    <html lang="pt-BR" className="dark">
      <body className="min-h-screen font-sans antialiased">
        <AppShell stats={stats} name={profile.name} targetRole={profile.targetRole} topo={<FaixaAtualizacao avaliacao={atualizacao} />}>
          {children}
        </AppShell>
        <AvisoAtualizacao avaliacao={atualizacao} />
      </body>
    </html>
  );
}
