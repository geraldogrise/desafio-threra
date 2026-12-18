mock_provider "google" {}
mock_provider "random" {}

variables {
  project_id     = "projeto-teste"
  deployer_email = "github-deployer@projeto-teste.iam.gserviceaccount.com"
}

run "sem_origem_nao_cria_ingestao" {
  command = plan

  assert {
    condition     = toset(keys(google_cloud_run_v2_job.this)) == toset(["extract", "migrate"])
    error_message = "Sem a origem só devem existir os jobs extract e migrate."
  }

  assert {
    condition     = toset(keys(google_cloud_scheduler_job.this)) == toset(["extract"])
    error_message = "A migração nunca pode ser agendada."
  }

  assert {
    condition     = !google_sql_database_instance.this.settings[0].ip_configuration[0].ipv4_enabled
    error_message = "O banco não pode ter IP público."
  }

  assert {
    condition     = length(google_cloud_run_v2_service_iam_member.invoker) == 0
    error_message = "Por padrão ninguém pode invocar a API."
  }
}

run "com_origem_cria_e_agenda_ingestao" {
  command = plan

  variables {
    source_database_url = "postgres://leitura:x@10.0.0.5/erp"
  }

  assert {
    condition     = contains(keys(google_cloud_scheduler_job.this), "ingest")
    error_message = "Com a origem, a ingestão deve ser criada e agendada."
  }

  assert {
    condition     = contains(keys(google_secret_manager_secret.this), "SOURCE_DATABASE_URL")
    error_message = "A conexão com a origem deve ficar no Secret Manager."
  }
}

run "recusa_api_publica" {
  command = plan

  variables {
    invokers = ["allUsers"]
  }

  expect_failures = [var.invokers]
}
