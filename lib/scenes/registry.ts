import type { SceneDef } from "./types";

type Loader = () => Promise<SceneDef>;

/**
 * Aula → cena. A chave é "<trilha>/<aula>". Cada módulo de cenas é carregado sob demanda,
 * então a página de uma aula só baixa o código da cena dela.
 */
const LOADERS: Record<string, Loader> = {
  // Fase 0 (piloto): cenas anexadas a aulas que já existem (as chaves das Fases 2 e 3 foram trocadas ao fechar cada fase).
  "system-design-interview/load-balancer-cdn-dns": () => import("./system-design/building-blocks").then((m) => m.resolucaoDns),

  // Fase 4: cenas nas aulas de system design (SD1: building blocks e designs clássicos).
  "system-design-interview/caching-em-todas-as-camadas": () => import("./system-design/fundamentos").then((m) => m.cachingEmTodasAsCamadas),
  "system-design-interview/escala-de-banco": () => import("./system-design/fundamentos").then((m) => m.escalaDeBanco),
  "system-design-interview/filas-streams-e-async": () => import("./system-design/fundamentos").then((m) => m.filasStreamsEAsync),
  "system-design-interview/rate-limiting-e-consistent-hashing": () => import("./system-design/fundamentos").then((m) => m.rateLimitingEConsistentHashing),
  "system-design-interview/url-shortener": () => import("./system-design/casos").then((m) => m.urlShortener),
  "system-design-interview/rate-limiter-distribuido": () => import("./system-design/casos").then((m) => m.rateLimiterDistribuido),
  "system-design-interview/chat-whatsapp": () => import("./system-design/casos").then((m) => m.chatWhatsapp),
  "system-design-interview/news-feed": () => import("./system-design/casos-sociais").then((m) => m.newsFeed),
  "system-design-interview/notificacoes": () => import("./system-design/casos-sociais").then((m) => m.notificacoes),
  "system-design-interview/pagamentos-e-idempotencia": () => import("./system-design/casos-sociais").then((m) => m.pagamentosEIdempotencia),
  "system-design-interview/airbnb-reservas": () => import("./system-design/casos-sociais").then((m) => m.airbnbReservas),
  "system-design-interview/uber-matching-geospatial": () => import("./system-design/casos-escala").then((m) => m.uberMatchingGeospatial),
  "system-design-interview/doordash-rastreamento": () => import("./system-design/casos-escala").then((m) => m.doordashRastreamento),
  "system-design-interview/netflix-streaming": () => import("./system-design/casos-escala").then((m) => m.netflixStreaming),
  "system-design-interview/google-search": () => import("./system-design/casos-escala").then((m) => m.googleSearch),

  // Fase 1: trilha Redes para Backend.
  "redes-backend/cliente-servidor-e-requisicao": () => import("./redes/fundamentos").then((m) => m.caminhoDaRequisicao),
  "redes-backend/modelo-osi-e-encapsulamento": () => import("./redes/fundamentos").then((m) => m.encapsulamento),
  "redes-backend/comunicacao-host-a-host": () => import("./redes/fundamentos").then((m) => m.redeLocal),
  "redes-backend/pacote-ip-ttl-e-fragmentacao": () => import("./redes/ip").then((m) => m.pacoteIp),
  "redes-backend/subredes-e-cidr": () => import("./redes/ip").then((m) => m.subredesECidr),
  "redes-backend/arp-icmp-ping-traceroute": () => import("./redes/ip").then((m) => m.arpEIcmp),
  "redes-backend/roteamento-e-gateway": () => import("./redes/ip").then((m) => m.roteamento),
  "redes-backend/nat-e-ip-publico": () => import("./redes/ip").then((m) => m.nat),
  "redes-backend/udp-datagramas": () => import("./redes/udp").then((m) => m.udpDatagramas),
  "redes-backend/servidor-udp-em-java": () => import("./redes/udp").then((m) => m.servidorUdp),
  "redes-backend/tcp-segmento-e-handshake": () => import("./redes/tcp").then((m) => m.handshakeTcp),
  "redes-backend/estados-e-fechamento-tcp": () => import("./redes/tcp").then((m) => m.estadosTcp),
  "redes-backend/controle-de-fluxo": () => import("./redes/tcp").then((m) => m.controleDeFluxo),
  "redes-backend/controle-de-congestionamento": () => import("./redes/tcp").then((m) => m.congestionamento),
  "redes-backend/sockets-e-filas-do-kernel": () => import("./redes/tcp").then((m) => m.filasDoKernel),
  "redes-backend/servidor-tcp-em-java": () => import("./redes/tcp").then((m) => m.servidorTcp),
  "redes-backend/dns-resolucao-e-cache": () => import("./redes/protocolos").then((m) => m.dnsResolucaoECache),
  "redes-backend/tls-handshake": () => import("./redes/protocolos").then((m) => m.tlsHandshake),
  "redes-backend/https-certificados-e-sni": () => import("./redes/protocolos").then((m) => m.httpsECertificados),
  "redes-backend/http1-http2-http3": () => import("./redes/protocolos").then((m) => m.http123),
  "redes-backend/mtu-mss-e-pmtud": () => import("./redes/performance").then((m) => m.mtuMssPmtud),
  "redes-backend/nagle-e-delayed-ack": () => import("./redes/performance").then((m) => m.nagleEDelayedAck),
  "redes-backend/custo-de-conexao-e-pooling": () => import("./redes/performance").then((m) => m.custoDeConexao),
  "redes-backend/portas-efemeras-e-time-wait": () => import("./redes/performance").then((m) => m.portasEfemeras),
  "redes-backend/proxy-e-reverse-proxy": () => import("./redes/proxies").then((m) => m.proxyEReverseProxy),
  "redes-backend/load-balancer-l4-vs-l7": () => import("./redes/proxies").then((m) => m.balanceamentoL4L7),
  "redes-backend/acesso-de-rede-ao-banco": () => import("./redes/proxies").then((m) => m.acessoAoBanco),
  "redes-backend/tcpdump-e-wireshark": () => import("./redes/diagnostico").then((m) => m.tcpdumpEWireshark),
  "redes-backend/o-que-acontece-ao-clicar-num-link": () => import("./redes/diagnostico").then((m) => m.cliqueNumLink),
  "redes-backend/incidentes-de-rede-reais": () => import("./redes/diagnostico").then((m) => m.incidentesDeRede),

  // Fase 2: trilha Docker do Básico ao Avançado.
  "docker/container-vs-vm": () => import("./docker/por-dentro").then((m) => m.containerVsVm),
  "docker/namespaces-cgroups-chroot": () => import("./docker/por-dentro").then((m) => m.namespacesCgroups),
  "docker/arquitetura-do-docker": () => import("./docker/por-dentro").then((m) => m.arquiteturaDocker),
  "docker/imagem-container-e-registry": () => import("./docker/imagens").then((m) => m.imagemContainerRegistry),
  "docker/camadas-e-overlayfs": () => import("./docker/imagens").then((m) => m.camadasEOverlayfs),
  "docker/ciclo-de-vida-do-container": () => import("./docker/imagens").then((m) => m.cicloDeVida),
  "docker/logs-em-containers": () => import("./docker/imagens").then((m) => m.logsEmContainers),
  "docker/redes-bridge-host-none": () => import("./docker/redes").then((m) => m.redesBridgeHostNone),
  "docker/redes-definidas-pelo-usuario-e-dns": () => import("./docker/redes").then((m) => m.redesDefinidasPeloUsuario),
  "docker/portas-iptables-e-macvlan": () => import("./docker/redes").then((m) => m.portasIptablesMacvlan),
  "docker/volumes-bind-mounts-tmpfs": () => import("./docker/storage").then((m) => m.volumesBindMountsTmpfs),
  "docker/persistencia-permissoes-e-backup": () => import("./docker/storage").then((m) => m.persistenciaPermissoesBackup),
  "docker/build-contexto-e-cache": () => import("./docker/dockerfile").then((m) => m.buildContextoECache),
  "docker/env-arg-e-usuario-nao-root": () => import("./docker/dockerfile").then((m) => m.argSegredoEUsuario),
  "docker/entrypoint-cmd-e-sinais": () => import("./docker/dockerfile-runtime").then((m) => m.entrypointCmdSinais),
  "docker/healthcheck-e-dockerignore": () => import("./docker/dockerfile-runtime").then((m) => m.healthcheckDockerignore),
  "docker/multi-stage-para-java": () => import("./docker/dockerfile").then((m) => m.multiStageParaJava),
  "docker/tags-digests-e-registry": () => import("./docker/dockerfile-runtime").then((m) => m.tagsDigestsRegistry),
  "docker/restart-policies-e-eventos": () => import("./docker/operacao").then((m) => m.restartPoliciesEEventos),
  "docker/compose-multi-container": () => import("./docker/compose").then((m) => m.composeMultiContainer),
  "docker/ordem-de-subida-e-healthchecks": () => import("./docker/compose").then((m) => m.ordemDeSubidaEHealthchecks),
  "docker/swarm-services-e-routing-mesh": () => import("./docker/swarm").then((m) => m.swarmServicesERoutingMesh),
  "docker/overlay-vip-e-dnsrr": () => import("./docker/swarm").then((m) => m.overlayVipEDnsrr),
  "docker/capabilities-seccomp-e-rootless": () => import("./docker/seguranca").then((m) => m.capabilitiesSeccompERootless),
  "docker/assinatura-sbom-secrets-e-contexto": () => import("./docker/seguranca").then((m) => m.assinaturaSbomSecretsEContexto),
  "docker/docker-api-com-java": () => import("./docker/operacao").then((m) => m.dockerApiComJava),

  // Fase 3: trilha Kubernetes do Básico ao Avançado.
  "kubernetes/por-que-kubernetes": () => import("./kubernetes/arquitetura").then((m) => m.porQueKubernetes),
  "kubernetes/control-plane": () => import("./kubernetes/arquitetura").then((m) => m.controlPlane2),
  "kubernetes/data-plane": () => import("./kubernetes/arquitetura").then((m) => m.dataPlane),
  "kubernetes/cluster-local-com-kind": () => import("./kubernetes/cluster").then((m) => m.clusterLocalComKind),
  "kubernetes/kubectl-kubeconfig-e-api": () => import("./kubernetes/cluster").then((m) => m.kubectlKubeconfigEApi),
  "kubernetes/etcd-backup-e-restore": () => import("./kubernetes/cluster").then((m) => m.etcdBackupERestore),
  "kubernetes/yaml-spec-e-status": () => import("./kubernetes/objetos").then((m) => m.yamlSpecEStatus),
  "kubernetes/namespaces-quotas-e-limits": () => import("./kubernetes/objetos").then((m) => m.namespacesQuotasELimits),
  "kubernetes/pod-por-dentro": () => import("./kubernetes/pods").then((m) => m.podPorDentro),
  "kubernetes/init-containers-e-sidecars": () => import("./kubernetes/pods").then((m) => m.initContainersESidecars),
  "kubernetes/static-pods-e-debug": () => import("./kubernetes/pods").then((m) => m.staticPodsEDebug),
  "kubernetes/terminacao-de-pods": () => import("./kubernetes/pods").then((m) => m.terminacaoDePods),
  "kubernetes/deployment-replicaset-pod": () => import("./kubernetes/deployments").then((m) => m.deploymentReplicasetPod),
  "kubernetes/rolling-update-surge-unavailable": () => import("./kubernetes/deployments").then((m) => m.rollingUpdate),
  "kubernetes/requests-limits-e-oom": () => import("./kubernetes/deployments").then((m) => m.requestsLimitsEOom),
  "kubernetes/probes-readiness-liveness-startup": () => import("./kubernetes/deployments").then((m) => m.probesDeSaude),
  "kubernetes/daemonsets": () => import("./kubernetes/workloads").then((m) => m.daemonSets),
  "kubernetes/statefulsets-e-pdb": () => import("./kubernetes/workloads").then((m) => m.statefulSetEPdb),
  "kubernetes/jobs-e-cronjobs": () => import("./kubernetes/workloads").then((m) => m.jobsECronjobs),
  "kubernetes/services-clusterip-nodeport-lb": () => import("./kubernetes/services").then((m) => m.serviceEIngress),
  "kubernetes/como-a-requisicao-chega-ao-pod": () => import("./kubernetes/servicos").then((m) => m.comoARequisicaoChega),
  "kubernetes/headless-externalname-e-traffic-policy": () => import("./kubernetes/servicos").then((m) => m.headlessExternalNameETrafficPolicy),
  "kubernetes/canary-e-blue-green-com-services": () => import("./kubernetes/servicos").then((m) => m.canaryEBlueGreen),
  "kubernetes/ingress-controller-e-regras": () => import("./kubernetes/ingress").then((m) => m.ingressControllerERegras),
  "kubernetes/ingress-tls-rewrite-e-503": () => import("./kubernetes/ingress").then((m) => m.ingressTlsRewriteE503),
  "kubernetes/gateway-api": () => import("./kubernetes/ingress").then((m) => m.gatewayApi),
  "kubernetes/configmaps-e-secrets": () => import("./kubernetes/armazenamento").then((m) => m.configMapsESecrets),
  "kubernetes/pv-pvc-e-storageclass": () => import("./kubernetes/armazenamento").then((m) => m.pvPvcEStorageClass),
  "kubernetes/access-modes-e-reclaim-policy": () => import("./kubernetes/armazenamento").then((m) => m.accessModesEReclaim),
  "kubernetes/hpa-e-o-algoritmo": () => import("./kubernetes/autoscaling").then((m) => m.hpaEOAlgoritmo),
  "kubernetes/stabilization-vpa-e-cluster-autoscaler": () => import("./kubernetes/autoscaling").then((m) => m.stabilizationVpaEClusterAutoscaler),
  "kubernetes/cni-e-rede-de-pods": () => import("./kubernetes/rede").then((m) => m.cniERedeDePods),
  "kubernetes/coredns-e-ndots": () => import("./kubernetes/rede").then((m) => m.corednsENdots),
  "kubernetes/network-policies": () => import("./kubernetes/rede").then((m) => m.networkPolicies),
  "kubernetes/rbac-roles-e-bindings": () => import("./kubernetes/seguranca").then((m) => m.rbacRolesEBindings),
  "kubernetes/service-accounts-e-usuarios": () => import("./kubernetes/seguranca").then((m) => m.serviceAccountsEUsuarios),
  "kubernetes/security-context-e-pod-security": () => import("./kubernetes/seguranca").then((m) => m.securityContextEPodSecurity),
  "kubernetes/scheduling-affinity-e-taints": () => import("./kubernetes/operacao").then((m) => m.schedulingAffinityETaints),
  "kubernetes/upgrade-do-cluster": () => import("./kubernetes/operacao").then((m) => m.upgradeDoCluster),
  "kubernetes/troubleshooting": () => import("./kubernetes/operacao").then((m) => m.troubleshooting),
  "kubernetes/helm-e-gitops": () => import("./kubernetes/operacao").then((m) => m.helmEGitops),
};

export function hasScene(track: string, lesson: string): boolean {
  return `${track}/${lesson}` in LOADERS;
}

export async function loadScene(track: string, lesson: string): Promise<SceneDef | null> {
  const loader = LOADERS[`${track}/${lesson}`];
  return loader ? loader() : null;
}

export const SCENE_KEYS = Object.keys(LOADERS);
