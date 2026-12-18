terraform {
  required_version = ">= 1.9"

  backend "gcs" {
    prefix = "auditoria" # bucket informado no init (-backend-config)
  }

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.7"
    }
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

variable "project_id" {
  type = string
}

variable "region" {
  type    = string
  default = "us-central1"
}

variable "name" {
  description = "Prefixo dos recursos."
  type        = string
  default     = "auditoria"
}

variable "deployer_email" {
  description = "Service account que publica imagens (saída do bootstrap)."
  type        = string
}

variable "db_tier" {
  type    = string
  default = "db-custom-2-8192"
}

variable "db_high_availability" {
  description = "true = instância regional (HA), cerca do dobro do custo."
  type        = bool
  default     = true
}

variable "deletion_protection" {
  description = "Impede destruir o banco por engano."
  type        = bool
  default     = true
}

variable "min_instances" {
  type    = number
  default = 1
}

variable "max_instances" {
  description = "Cada instância abre até 25 conexões (pools de 20 + 5)."
  type        = number
  default     = 5
}

variable "ai_model" {
  type    = string
  default = "gemini-3.8-flash"
}

variable "ai_location" {
  description = "Local do Vertex AI: \"global\" ou uma região que ofereça o modelo."
  type        = string
  default     = "global"
}

variable "source_database_url" {
  description = "Conexão somente leitura com a origem (ERP/SAP, Campo, GED). Vazia = ingestão não é criada."
  type        = string
  default     = ""
  sensitive   = true
}

variable "invokers" {
  description = "Quem pode chamar a API, ex.: [\"group:auditores@empresa.com\"]. A API não tem login próprio."
  type        = set(string)
  default     = []

  validation {
    condition     = !anytrue([for m in var.invokers : contains(["allUsers", "allAuthenticatedUsers"], m)])
    error_message = "A API não tem autenticação própria: não pode ser aberta ao público."
  }
}
