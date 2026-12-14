export type AuthoritativePaymentState =
  | {
      status: 'SUCCESS';
      providerPaymentId: string;
      amountPaise: number;
      fetchTimestamp: Date;
      raw: unknown;
    }
  | {
      status: 'FAILED';
      providerPaymentId: string;
      fetchTimestamp: Date;
      raw: unknown;
    }
  | {
      status: 'PENDING';
      providerPaymentId: string;
      fetchTimestamp: Date;
      raw: unknown;
    };

export interface ReconciliationProvider {
  fetchAuthoritativeState(externalPaymentId: string): Promise<AuthoritativePaymentState>;
}
