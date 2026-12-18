mock_provider "google" {}

variables {
  project_id           = "projeto-teste"
  github_repository_id = "123"
}

run "restringe_quem_troca_token" {
  command = plan

  assert {
    condition = alltrue([
      for c in ["repository_id == '123'", "ref == 'refs/heads/main'", "environment == 'gcp'"] :
      strcontains(google_iam_workload_identity_pool_provider.github.attribute_condition, c)
    ])
    error_message = "O provedor precisa restringir repositório, branch e environment."
  }

  assert {
    condition     = google_storage_bucket.tf_state.public_access_prevention == "enforced"
    error_message = "O bucket de state não pode ser público."
  }
}

run "recusa_nome_no_lugar_do_id" {
  command = plan

  variables {
    github_repository_id = "dono/repo"
  }

  expect_failures = [var.github_repository_id]
}
