/** Notificado quando fatos de um contrato mudam (ex.: aprovação humana); recalcula saldo e reaudita. */
export interface ContractChangeListener {
  onContractFactsChanged(contractId: string, reason: string): Promise<void>;
}
export const CONTRACT_CHANGE_LISTENER = Symbol('CONTRACT_CHANGE_LISTENER');
