> **Em uma frase:** sem *user namespace*, o `root` de dentro do container é o **UID 0 do host**, contido por camadas que você controla (capabilities, seccomp, AppArmor ou SELinux, `no-new-privileges`, sistema de arquivos somente leitura); reduzir cada uma delas ao mínimo, não rodar como root e, quando possível, usar *userns-remap* ou o modo **rootless**, é o que separa uma fuga de container que dá acesso ao host de uma que não dá.

## O problema

Um container roda `docker run -v /:/host` por conveniência de depuração. Dentro dele, o processo é UID 0 e lê e escreve em tudo o que está no disco do host, inclusive `/etc/shadow`. Em outro caso, a `loja-api` roda como root, tem uma vulnerabilidade de execução remota de código, e o atacante agora tem um shell com UID 0 e 14 *capabilities* em um processo que enxerga o socket do Docker, porque alguém o montou para um painel de monitoramento. Dois cenários, a mesma moral: **"é só um container" não é uma fronteira de segurança**, e a profundidade da defesa depende do que você configurou.

A aula 1 mostrou que o container é um processo do host com visão restrita. A aula 14 pediu um `USER` não-root. Aqui aparece o resto do cinto de segurança.

## Como funciona

### Root no container é o root do host (sem userns)

Por padrão, o UID 0 do container **é** o UID 0 do host: o kernel não faz tradução. O que impede esse processo de fazer o que o root faria no host são as camadas abaixo. Se uma delas é removida (um `--privileged`, uma montagem do `/`, o `docker.sock`), a contenção some. Um arquivo `-rw-r----- root shadow` do host montado em um container que roda como root é legível, e um `chown` ou `mount` dependem só das capabilities.

### Capabilities

O root do Linux é dividido em ~40 **capabilities** (`CAP_CHOWN`, `CAP_NET_ADMIN`, `CAP_SYS_ADMIN`...). O Docker inicia o container com uma lista **reduzida de 14**. Um programa Java que lê `/proc/self/status` e decodifica o `CapEff` mostra exatamente isso:

```java
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

public class Caps {
    static final String[] NOMES = {
        "CHOWN", "DAC_OVERRIDE", "DAC_READ_SEARCH", "FOWNER", "FSETID", "KILL", "SETGID", "SETUID", "SETPCAP",
        "LINUX_IMMUTABLE", "NET_BIND_SERVICE", "NET_BROADCAST", "NET_ADMIN", "NET_RAW", "IPC_LOCK", "IPC_OWNER",
        "SYS_MODULE", "SYS_RAWIO", "SYS_CHROOT", "SYS_PTRACE", "SYS_PACCT", "SYS_ADMIN", "SYS_BOOT", "SYS_NICE",
        "SYS_RESOURCE", "SYS_TIME", "SYS_TTY_CONFIG", "MKNOD", "LEASE", "AUDIT_WRITE", "AUDIT_CONTROL", "SETFCAP",
        "MAC_OVERRIDE", "MAC_ADMIN", "SYSLOG", "WAKE_ALARM", "BLOCK_SUSPEND", "AUDIT_READ", "PERFMON", "BPF",
        "CHECKPOINT_RESTORE"
    };

    static List<String> decodificar(long mascara) {
        List<String> out = new ArrayList<>();
        for (int bit = 0; bit < NOMES.length; bit++) {
            if ((mascara & (1L << bit)) != 0) out.add(NOMES[bit]);
        }
        return out;
    }

    public static void main(String[] args) throws Exception {
        for (String linha : Files.readAllLines(Path.of("/proc/self/status"))) {
            if (linha.startsWith("CapEff:")) {
                long mascara = Long.parseUnsignedLong(linha.substring(7).strip(), 16);
                List<String> caps = decodificar(mascara);
                System.out.printf("CapEff=%016x -> %d capabilities%n%s%n", mascara, caps.size(), caps);
            }
            if (linha.startsWith("NoNewPrivs:") || linha.startsWith("Seccomp:")) System.out.println(linha.replaceAll("\\s+", " "));
        }
    }
}
```

Executado dentro de containers `eclipse-temurin:21-jdk` com três configurações:

```text
docker run ...
CapEff=00000000a80425fb -> 14 capabilities
[CHOWN, DAC_OVERRIDE, FOWNER, FSETID, KILL, SETGID, SETUID, SETPCAP, NET_BIND_SERVICE, NET_RAW, SYS_CHROOT, MKNOD, AUDIT_WRITE, SETFCAP]
NoNewPrivs: 0   Seccomp: 2

docker run --cap-drop ALL --cap-add NET_BIND_SERVICE --security-opt no-new-privileges ...
CapEff=0000000000000400 -> 1 capabilities
[NET_BIND_SERVICE]
NoNewPrivs: 1   Seccomp: 2

docker run --privileged ...
CapEff=000001ffffffffff -> 41 capabilities     (todas)
Seccomp: 0
```

A regra de ouro é **`--cap-drop ALL` e devolver só o necessário** (`--cap-add NET_BIND_SERVICE`, por exemplo, para escutar em uma porta baixa; em containers recentes, as portas a partir de 0 já são liberadas para qualquer usuário, então muitas aplicações nem precisam). Uma aplicação Java que só escuta uma porta alta e fala com um banco não precisa de nenhuma capability. Com `--cap-drop ALL`, um `chown` dentro do container falha com `Operation not permitted`, em vez de funcionar como no padrão.

O `--privileged` é o oposto: **todas** as capabilities, sem filtro de seccomp (`Seccomp: 0`), acesso a todos os dispositivos do host e AppArmor desligado. Na prática, é o root do host com um namespace de enfeite. Evite-o; se precisar de algo específico (`/dev/fuse`, um `--cap-add SYS_PTRACE` para depurar), peça só isso.

### Seccomp, AppArmor e SELinux

O **seccomp** filtra as chamadas de sistema (*syscalls*) que o processo pode fazer. O Docker aplica um perfil padrão, uma lista de permissões, que, segundo a documentação, **bloqueia cerca de 44 syscalls de mais de 300**, as perigosas e raramente necessárias (`kexec_load`, `bpf` sem a capability, `unshare` sem `CAP_SYS_ADMIN`). Um exemplo verificável: `docker run --rm alpine unshare --user --map-root-user id` falha com `unshare(0x10000000): Operation not permitted`, e o mesmo comando com `--security-opt seccomp=unconfined` funciona. Não desligue o seccomp para "resolver" um erro: descubra qual syscall é bloqueada (`strace`, os logs de auditoria) e use um perfil personalizado (`--security-opt seccomp=perfil.json`) que libera só ela.

**AppArmor** (Debian e Ubuntu) e **SELinux** (Red Hat e derivados) são sistemas de controle de acesso obrigatório: o perfil `docker-default` do AppArmor, por exemplo, impede escrever em partes do `/proc` e `/sys`. No SELinux, os volumes precisam de rótulo (`-v dados:/dados:Z`, ou `:z` para compartilhar), ou o processo é bloqueado ao acessá-los. O Docker aplica ambos por padrão onde o sistema operacional os tem; desligar (`--security-opt apparmor=unconfined`, `label=disable`) é abrir mão da camada.

### no-new-privileges e sistema de arquivos somente leitura

`--security-opt no-new-privileges` define o bit `NoNewPrivs` (`NoNewPrivs: 1` no `status`): o processo e seus filhos **não conseguem ganhar privilégios** por `setuid` ou capabilities de arquivo. Um binário `sudo` ou `su` dentro da imagem deixa de ser uma escada. E `--read-only` monta o rootfs somente leitura; combinado com `--tmpfs /tmp`, uma escrita fora dos locais permitidos falha com `Read-only file system`, o que impede um atacante de plantar um binário ou alterar a configuração:

```bash
docker run --rm --read-only --tmpfs /tmp alpine sh -c 'touch /x; touch /tmp/ok && echo tmp-ok'
```

A saída:

```text
touch: /x: Read-only file system
tmp-ok
```

### userns-remap e rootless

Dois mecanismos quebram a equivalência entre o root do container e o do host. O **userns-remap** (`"userns-remap": "default"` no `daemon.json`) faz o daemon, que **continua rodando como root**, mapear o UID 0 do container para um UID sem privilégios do host, em uma faixa de `/etc/subuid`. Uma fuga do container deixa o atacante como um usuário comum. O custo: o daemon fica com um espaço de imagens e volumes por faixa, e alguns recursos (`--privileged`, `--network host`, `--pid host`) exigem ajustes.

O modo **rootless** vai além: o **próprio daemon e os containers rodam sem root**, em um user namespace de um usuário comum, e o socket fica em `$XDG_RUNTIME_DIR/docker.sock`. Instala-se com `dockerd-rootless-setuptool.sh install`. Uma falha no `dockerd` também não dá root ao atacante. As limitações são concretas: portas abaixo de 1024 pedem o ajuste do `net.ipv4.ip_unprivileged_port_start`; a rede passa por um intermediário em espaço de usuário (RootlessKit com `slirp4netns`), com mais custo e algumas restrições; alguns drivers de storage dependem da versão do kernel; os limites de cgroup exigem o cgroup v2 com delegação via systemd; e não há AppArmor. A documentação do Docker lista os requisitos e as restrições.

## Na prática

Uma linha de base razoável para um serviço Java no Compose, juntando tudo (parte do que a aula 21 abriu):

```yaml
services:
  api:
    image: loja/api:1.0
    user: "10001:10001"
    read_only: true
    tmpfs:
      - /tmp:size=64m
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
```

Para descobrir o que **não** deveria estar ali, três verificações no host: `docker ps --quiet | xargs docker inspect --format '{{.Name}} privileged={{.HostConfig.Privileged}} caps={{.HostConfig.CapAdd}}'` (quem roda privilegiado), `docker inspect <c> --format '{{json .Mounts}}'` (quem monta `/` ou `docker.sock`) e `docker top <c> -o user` (quem roda como root). Um scanner como o Docker Bench for Security automatiza a checagem do CIS Docker Benchmark.

## Armadilhas comuns

- **`-v /var/run/docker.sock:/var/run/docker.sock`.** Quem controla o socket cria um container privilegiado montando `/`: equivale a root no host. Em painéis e CI, use um *proxy* de socket com permissões limitadas, ou rootless.
- **`--privileged` para "fazer funcionar".** Concede tudo. Descubra a capability, o device ou o syscall necessário.
- **Achar que `USER app` resolve tudo.** Ajuda, mas não substitui `cap_drop`, `read_only` e `no-new-privileges`: um usuário não-root ainda pode ter capabilities se o Compose as adicionar.
- **Desligar o seccomp ou o AppArmor (`unconfined`) para resolver um erro.** Troque por um perfil que libera só a syscall.
- **`--cap-add SYS_ADMIN` "só para um teste".** A `CAP_SYS_ADMIN` é quase tão poderosa quanto o `--privileged`. Evite.
- **Esquecer o rootfs somente leitura em imagens que gravam em `/tmp`, `/var/log` ou `/home`.** O `--read-only` precisa dos `tmpfs` certos, ou a aplicação falha de forma intermitente.
- **Assumir que rootless é igual ao Docker normal.** Portas baixas, rede e storage mudam: teste a aplicação nesse modo antes de migrar.

## Checklist de domínio

- [ ] Você explica por que o root do container é o root do host sem user namespace, e o que o contém
- [ ] Você lista as 14 capabilities padrão e usa `--cap-drop ALL` com `--cap-add` mínimo
- [ ] Você sabe o que `--privileged` concede e por que evitá-lo
- [ ] Você descreve o perfil seccomp padrão, o AppArmor e o SELinux, e sabe o que `unconfined` abandona
- [ ] Você aplica `no-new-privileges`, `read_only` com `tmpfs` e `user` não-root
- [ ] Você compara userns-remap e rootless, e lista as limitações do rootless
- [ ] Você reconhece o risco de montar o `docker.sock` ou o `/` do host

## Para ir além

- [Docker Docs: segurança do Docker (visão geral)](https://docs.docker.com/engine/security/)
- [Docker Docs: perfis seccomp](https://docs.docker.com/engine/security/seccomp/)
- [Docker Docs: modo rootless](https://docs.docker.com/engine/security/rootless/)
- [Docker Docs: isolar containers com um user namespace](https://docs.docker.com/engine/security/userns-remap/)
- [Docker Docs: capabilities e privilégios de runtime (docker run)](https://docs.docker.com/reference/cli/docker/container/run/#runtime-privilege-and-linux-capabilities)
- [CIS Docker Benchmark e o Docker Bench for Security](https://github.com/docker/docker-bench-security)
