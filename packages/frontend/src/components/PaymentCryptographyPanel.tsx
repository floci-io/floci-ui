import {
  PaymentCryptographyCertificateSection,
  type PaymentCryptographyCertificateSectionProps,
} from "@/components/PaymentCryptographyCertificateSection";
import {
  PaymentCryptographyExportSection,
  type PaymentCryptographyExportSectionProps,
} from "@/components/PaymentCryptographyExportSection";
import {PaymentCryptographyLifecycleSection} from "@/components/PaymentCryptographyLifecycleSection";
import {PaymentCryptographyPolicySection} from "@/components/PaymentCryptographyPolicySection";
import {PaymentCryptographyReplicationSection} from "@/components/PaymentCryptographyReplicationSection";
import {capabilityFor} from "@/lib/capabilities";
import {isPaymentKey} from "@/lib/paymentCryptography";
import type {CapabilitySchema, ResourceActionName} from "@/types/schema";

/**
 * The panel shows what the sections show, so it holds the contract of the
 * section it hands the account's keys to, and the capability the key's usage
 * is offered under.
 */
export interface PaymentCryptographyPanelProps
  extends PaymentCryptographyCertificateSectionProps,
    PaymentCryptographyExportSectionProps {
  capabilities: Array<CapabilitySchema<ResourceActionName>>;
}

/**
 * The panels a payment key has of its own.
 *
 * <p>Everything else a key shows comes from the schema, but five things are
 * not: the certificate of a key's public half, whether the key may be used, the
 * policy that lets another account use it, the Regions it is replicated to, and
 * the material it leaves under.
 *
 * <p>The panel holds the key the console read, never the row of the table: a row
 * carries none of these, so a panel handed one would speak about a key it has
 * not read.
 */
export function PaymentCryptographyPanel({
  cloud,
  resource,
  keyUnreadable,
  accountResources,
  accountResourcesLoading,
  accountResourcesError,
  schema,
  runtimeReachable,
  capabilities,
}: PaymentCryptographyPanelProps) {
  if (resource && !isPaymentKey(resource)) return null;

  return (
    <>
      {resource || keyUnreadable ? (
        <PaymentCryptographyCertificateSection
          resource={resource}
          keyUnreadable={keyUnreadable}
        />
      ) : null}
      <PaymentCryptographyLifecycleSection
        cloud={cloud}
        resource={resource}
        keyUnreadable={keyUnreadable}
        runtimeReachable={runtimeReachable}
        usageCapability={capabilityFor(capabilities, "setKeyUsage")}
      />
      <PaymentCryptographyPolicySection
        cloud={cloud}
        resource={resource}
        keyUnreadable={keyUnreadable}
        runtimeReachable={runtimeReachable}
        policyCapability={capabilityFor(capabilities, "setKeyPolicy")}
      />
      <PaymentCryptographyReplicationSection
        cloud={cloud}
        resource={resource}
        keyUnreadable={keyUnreadable}
        runtimeReachable={runtimeReachable}
        replicationCapability={capabilityFor(capabilities, "setKeyReplication")}
      />
      <PaymentCryptographyExportSection
        cloud={cloud}
        resource={resource}
        keyUnreadable={keyUnreadable}
        accountResources={accountResources}
        accountResourcesLoading={accountResourcesLoading}
        accountResourcesError={accountResourcesError}
        schema={schema}
        runtimeReachable={runtimeReachable}
      />
    </>
  );
}
