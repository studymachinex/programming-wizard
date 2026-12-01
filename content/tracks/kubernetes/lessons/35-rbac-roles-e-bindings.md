> **Em uma frase:** o **RBAC** decide o que cada identidade pode fazer na API do Kubernetes: um **Role** (de um namespace) ou **ClusterRole** (do cluster) lista permissões (verbos sobre recursos), um **RoleBinding** ou **ClusterRoleBinding** as concede a usuários, grupos ou ServiceAccounts, e o modelo é **só aditivo**: não existe regra de negação, quem não foi concedido é negado.

## O problema

O pipeline de deploy da empresa roda com o token de `cluster-admin`, porque "era o jeito de fazer funcionar". Uma dependência do pipeline é comprometida e o atacante, com esse token, lê todos os Secrets de todos os namespaces, cria um pod privilegiado e some. Em outra equipe, uma aplicação Java que só precisa listar os pods do próprio namespace roda com a ServiceAccount `default` que alguém, meses atrás, ligou a um `ClusterRoleBinding` amplo "para testar".

Os dois casos têm a mesma causa: **ninguém sabia dizer, pergunta por pergunta, o que cada identidade podia fazer**. O RBAC é o mecanismo que torna a pergunta respondível e que permite dar a cada identidade o mínimo de que ela precisa.

## Como funciona

### Onde o RBAC entra

Todo pedido à API passa por três etapas, em ordem (aula 5): **autenticação** (quem é você), **autorização** (você pode fazer isso) e **admission** (o pedido é aceitável, e pode ser alterado). O RBAC é a etapa do meio. O API server aceita vários autorizadores em sequência (`--authorization-mode=Node,RBAC` é o padrão do kubeadm): o primeiro que permite vence, e, se nenhum permite, a resposta é **403 Forbidden**.

### Os quatro objetos

| Objeto | Escopo | O que é |
|---|---|---|
| **Role** | um namespace | uma lista de regras (permissões) |
| **ClusterRole** | o cluster | uma lista de regras, para recursos do cluster (nodes) ou reutilizável |
| **RoleBinding** | um namespace | liga sujeitos a um Role **ou** ClusterRole, dentro daquele namespace |
| **ClusterRoleBinding** | o cluster | liga sujeitos a um ClusterRole, em **todos** os namespaces |

Uma regra tem `apiGroups` (o grupo da API; vazio, `""`, é o grupo *core*, onde estão pods e secrets), `resources`, `verbs` e, opcionalmente, `resourceNames`:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: pod-reader
  namespace: rbac
rules:
  - apiGroups: [""]
    resources: ["pods", "pods/log"]
    verbs: ["get", "list", "watch"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: app-le-pods
  namespace: rbac
subjects:
  - kind: ServiceAccount
    name: app
    namespace: rbac
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: pod-reader
```

Os **sujeitos** são de três tipos: `User` e `Group` (strings que vêm da autenticação: o CN e as O do certificado, os claims do OIDC) e `ServiceAccount` (um objeto do cluster, aula 36). O `roleRef` é **imutável**: para trocar o papel de um binding, apague e recrie.

### As quatro combinações

- **Role + RoleBinding**: o caso comum. A permissão vale só no namespace do binding.
- **ClusterRole + RoleBinding**: a permissão do ClusterRole é concedida **apenas no namespace do binding**. É o padrão para reutilizar um papel (`view`, `edit`) em vários namespaces sem copiá-lo. No laboratório, o `view` ligado por RoleBinding em `rbac` deixou a ServiceAccount listar Deployments **em `rbac`** e **não em `default`**.
- **ClusterRole + ClusterRoleBinding**: a permissão vale em **todos** os namespaces e sobre recursos do cluster (nodes, namespaces, PersistentVolumes). Use com parcimônia.
- **Role + ClusterRoleBinding**: não existe. Um binding de cluster só aponta para ClusterRole.

Há uma consequência fácil de esquecer: um RoleBinding **nunca** concede acesso a recursos sem namespace (nodes). Para isso, só um ClusterRoleBinding.

### Verbos, subrecursos e nomes

Os verbos seguem os métodos HTTP: `get`, `list`, `watch`, `create`, `update`, `patch`, `delete` e `deletecollection`. Dois detalhes que surpreendem:

- **`list` e `watch` devolvem o conteúdo.** Quem pode `list` secrets lê **todos** os secrets do namespace, mesmo sem poder `get` um por um. Tratar `list` como inofensivo é um erro clássico.
- **Subrecursos são recursos separados.** `pods` não inclui `pods/log`, `pods/exec` nem `pods/portforward`: cada um precisa ser concedido. No laboratório, um papel só com `get` em `pods` **negou** `pods/log` (`kubectl auth can-i get pods --subresource=log` respondeu `no`), e um papel só com `create` em `pods/exec` permitiu o exec e **negou** a leitura de pods. Já um papel com `verbs: ["*"]` em `pods` ainda negou `pods/exec` e `secrets`: o curinga cobre os verbos, não os outros recursos.

O curinga `*` vale para `verbs`, `resources` e `apiGroups`. `resourceNames` restringe a regra a objetos específicos (`resourceNames: ["app-config"]` em `configmaps`), mas **não funciona** com `list`, `watch` e `create` de forma útil, porque nesses pedidos o nome não está na requisição (com `list` e `watch`, só se o cliente usar `fieldSelector=metadata.name=...`). Existem ainda as `nonResourceURLs` (como `/healthz`, `/metrics`), que só entram em ClusterRoles.

### Papéis prontos, agregação e o grupo especial

O cluster já vem com ClusterRoles de uso geral: `cluster-admin` (tudo, em tudo), `admin` (quase tudo dentro de um namespace, inclusive criar bindings), `edit` (ler e escrever objetos, sem mexer em papéis) e `view` (somente leitura, **sem Secrets**). O `view` é uma **agregação**: o campo `aggregationRule` seleciona outros ClusterRoles por label (`rbac.authorization.k8s.io/aggregate-to-view: "true"`) e o controller junta as regras deles. Quando você instala um CRD, pode dar um ClusterRole com essa label para que `view`, `edit` e `admin` passem a cobrir o novo recurso.

O grupo **`system:masters`** é especial: no laboratório, o `ClusterRoleBinding cluster-admin` tem como sujeito esse grupo, e certificados com `O=system:masters` são superusuários que **nem passam por um binding revogável**. Não emita certificados com esse grupo para pessoas.

### Impedindo a escalada de privilégio

Se bastasse poder criar Roles para virar administrador, o RBAC não valeria nada. A API impede isso: criar ou atualizar um Role (ou um binding) exige que o autor **já tenha** todas as permissões que está concedendo, a não ser que tenha o verbo especial **`escalate`** (para papéis) ou **`bind`** (para bindings). No laboratório, uma ServiceAccount com permissão de `create` em `roles` tentou criar um Role com `get` em `secrets`:

```text
Error from server (Forbidden): roles.rbac.authorization.k8s.io "pega-secrets" is forbidden:
user "system:serviceaccount:esc:gestor" ... is attempting to grant RBAC permissions not currently held:
{APIGroups:[""], Resources:["secrets"], Verbs:["get"]}
```

Com um ClusterRole que concedia `escalate` e `bind`, a mesma criação funcionou. Esses dois verbos são tão poderosos quanto `cluster-admin`: nunca os conceda a aplicações.

## Na prática

**Responda as perguntas com o `kubectl auth can-i`.** Ele consulta o próprio autorizador, então a resposta é a verdade, e `--as` e `--as-group` fazem você se passar por outra identidade (se você tem permissão de `impersonate`):

```text
$ kubectl auth can-i list pods -n rbac --as=system:serviceaccount:rbac:app
yes
$ kubectl auth can-i list pods -n default --as=system:serviceaccount:rbac:app
no
$ kubectl auth can-i --list -n rbac --as=system:serviceaccount:rbac:app
Resources     Non-Resource URLs   Resource Names   Verbs
pods/log      []                  []               [get list watch]
pods          []                  []               [get list watch]
...
$ kubectl get pods -n default --as=system:serviceaccount:rbac:app
Error from server (Forbidden): pods is forbidden: User "system:serviceaccount:rbac:app"
cannot list resource "pods" in API group "" in the namespace "default"
```

A mensagem do 403 diz **quem** (usuário), **o quê** (verbo e recurso), o **grupo de API** e o **namespace**: com ela você escreve a regra que falta. Atenção a um detalhe do `can-i`: `pods/log` na linha de comando é lido como o recurso `pods` com o **nome** `log`; use `--subresource=log`.

**Princípio do menor privilégio, na prática:**

- **Uma ServiceAccount por aplicação**, nunca a `default`, e um Role com só o que ela usa (aula 36).
- **Prefira Role e RoleBinding a ClusterRole e ClusterRoleBinding.** Um ClusterRole reutilizável ligado por RoleBinding dá o mesmo resultado com escopo menor.
- **Evite curingas** em `resources` e `verbs`, e desconfie de `secrets` com `list`, de `pods/exec`, de `nodes/proxy` e de `impersonate`.
- **Quem pode criar pods em um namespace pode, na prática, ler os Secrets e usar as ServiceAccounts dele**, porque pode montá-los em um pod que controla. Conceda `create pods` com o mesmo cuidado que `get secrets`.
- **Revise periodicamente**: `kubectl get clusterrolebindings -o wide` e a busca por `cluster-admin`. Ferramentas como `kubectl-who-can` (plugin da comunidade) respondem "quem pode apagar pods aqui", e o log de auditoria do API server registra quem fez o quê.
- **Versione os papéis no Git** (aula 41) e aplique com `kubectl auth reconcile` ou com a ferramenta de GitOps, para que a revisão aconteça em pull request.

## Armadilhas comuns

- **`cluster-admin` para "fazer funcionar".** Um token comprometido vira o cluster inteiro; descubra o verbo que falta pelo 403.
- **Achar que existe regra de negação.** Não há: se uma permissão sobra, é porque algum binding a concede; procure por `can-i --list` e pelos bindings do sujeito.
- **ClusterRoleBinding quando bastava RoleBinding.** O efeito é todos os namespaces, inclusive os futuros.
- **Tratar `list` como seguro.** `list secrets` lê todos os valores.
- **Esquecer os subrecursos.** `pods` não inclui `pods/log`; e `pods/exec` e `pods/portforward` são acesso remoto ao container.
- **Confiar em `resourceNames` para `create` ou `list`.** O nome não vem na requisição; a regra não restringe como se espera.
- **Conceder `escalate`, `bind` ou `impersonate`.** Cada um permite contornar o RBAC.
- **Esquecer que `roleRef` é imutável.** Um binding errado se apaga e se recria.
- **Emitir certificados com `O=system:masters`.** É um superusuário que não depende de binding algum.

## Checklist de domínio

- [ ] Você descreve o lugar do RBAC entre a autenticação e o admission
- [ ] Você escolhe entre Role, ClusterRole, RoleBinding e ClusterRoleBinding, e explica ClusterRole + RoleBinding
- [ ] Você escreve uma regra com `apiGroups`, `resources`, `verbs` e sabe o papel dos subrecursos e do `resourceNames`
- [ ] Você sabe que o modelo é aditivo e que `list` lê conteúdo
- [ ] Você explica a prevenção de escalada (`escalate`, `bind`) e a agregação de ClusterRoles
- [ ] Você diagnostica um 403 com `kubectl auth can-i`, `--as` e `--list`

## Para ir além

- [Kubernetes: Using RBAC Authorization](https://kubernetes.io/docs/reference/access-authn-authz/rbac/)
- [Kubernetes: Controlling Access to the API](https://kubernetes.io/docs/concepts/security/controlling-access/)
- [Kubernetes: RBAC Good Practices](https://kubernetes.io/docs/concepts/security/rbac-good-practices/)
- [Kubernetes: Authorization Overview](https://kubernetes.io/docs/reference/access-authn-authz/authorization/)
