# CI/CD e infraestrutura na GCP

| Caminho | O que faz | Quem executa |
|---|---|---|
| `.github/workflows/ci.yml` | Tipos, lint, testes, imagem Docker com PostgreSQL e testes do Terraform | Todo push e PR |
| `.github/workflows/deploy.yml` | CI → `terraform apply` → imagem → migração → nova revisão da API | Push na `main` |
| `infra/bootstrap` | APIs, bucket de state e acesso do GitHub sem chave JSON (Workload Identity) | Uma pessoa, uma vez |
| `infra/gcp` | Rede privada, Cloud SQL, Secret Manager, Cloud Run (API e jobs), Scheduler | O workflow de deploy |

Enquanto a variável `GCP_PROJECT_ID` não existir no repositório, o deploy é pulado e só o CI roda.

## Ativar o deploy

> **Gera custo.** O padrão (banco com HA e 1 instância mínima) segue a estimativa do `ARCHITECTURE.md`:
> cerca de US$ 320–430/mês. Para um ambiente de teste, reduza `db_tier`, `db_high_availability` e
> `min_instances` em `infra/gcp/variables.tf` antes do primeiro deploy.

1. **Environment primeiro.** No GitHub, em *Settings → Environments*, crie `gcp`, limite à branch `main` e adicione
   um revisor. Sem revisor, todo push na `main` aplica a infraestrutura sem perguntar.
2. **Bootstrap**, com papel de Owner em um projeto com faturamento ativo:

   ```bash
   gcloud auth application-default login
   cd infra/bootstrap
   terraform init
   terraform apply -var project_id=MEU_PROJETO \
     -var github_repository_id="$(gh api repos/geraldogrise/desafio-threra --jq .id)"
   ```

   O state do bootstrap fica em um arquivo local (fora do Git). Guarde-o.
3. **Variáveis do GitHub**, a partir da saída do passo anterior:

   ```bash
   terraform output -json github_variables | jq -r 'to_entries[] | "\(.key) \(.value)"' |
     while read -r k v; do gh variable set "$k" --body "$v"; done
   ```
4. **Origem (opcional).** Com o secret `SOURCE_DATABASE_URL` no GitHub, o job de ingestão é criado e agendado de hora
   em hora. O banco de origem precisa ser alcançável pela VPC (VPN, Interconnect ou peering), o que não é criado aqui.
5. **Deploy:** push na `main` ou *Actions → Deploy → Run workflow*.

## Decisões

- **API fechada por padrão.** A aplicação não tem login, então só entra quem estiver em `invokers` (IAM).
  Para testar: `gcloud run services proxy auditoria --region us-central1`.
- **Banco sem IP público**, acessado pelo conector do Cloud SQL (TLS + IAM).
- **Terraform não controla a imagem.** Ele cria serviço e jobs com uma imagem provisória; o deploy troca a imagem.
  A migração roda antes da nova revisão: se falhar, a API anterior continua no ar. Por isso, migrações precisam
  ser compatíveis com a versão anterior.
- **Duas identidades no CI:** uma para o Terraform (ampla) e outra que só publica imagens. Ambas só funcionam a partir
  da `main` e do environment `gcp`.
- **A senha do banco fica no state**, em bucket privado e versionado. Restrinja quem lê esse bucket.

## Diferenças em relação ao ARCHITECTURE.md

Não foram criados: Datastream/réplica da origem, IAP, exportação para BigQuery e Private Service Connect para o Vertex AI
(a chamada usa o endpoint padrão do Google, autenticada pela service account).

## Validar localmente

```bash
cd infra/gcp
terraform init -backend=false && terraform validate && terraform test   # simulado, não acessa a GCP
```
