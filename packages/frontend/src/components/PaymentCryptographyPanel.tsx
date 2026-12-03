import {
  PaymentCryptographyCertificateSection,
  type PaymentCryptographyCertificateSectionProps,
} from "@/components/PaymentCryptographyCertificateSection";
import {PaymentCryptographyLifecycleSection} from "@/components/PaymentCryptographyLifecycleSection";
import {PaymentCryptographyPolicySection} from "@/components/PaymentCryptographyPolicySection";
import {PaymentCryptographyReplicationSection} from "@/components/PaymentCryptographyReplicationSection";
import {capabilityFor} from "@/lib/capabilities";
import {isPaymentKey} from "@/lib/paymentCryptography";
import type {CloudProvider} from "@/types/cloud";
import type {CapabilitySchema, ResourceActionName} from "@/types/schema";

interface PaymentCryptographyPanelProps extends PaymentCryptographyCertificateSectionProps {
  cloud: CloudProvider;
  runtimeReachable: boolean;
  capabilities: Array<CapabilitySchema<ResourceActionName>>;
}

/**
 * The panels a payment key has of its own.
 *
 * <p>Everything else a key shows comes from the schema, but four things are
 * not: the certificate of a key's public half, whether the key may be used, the
 * policy that lets another account use it, and the Regions it is replicated to.
 *
 * <p>The panel holds the key the console read, never the row of the table: a row
 * carries none of these, so a panel handed one would speak about a key it has
 * not read.
 */
export function PaymentCryptographyPanel({
  cloud,
  resource,
  keyUnreadable,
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
      />
      <PaymentCryptographyReplicationSection
        cloud={cloud}
        resource={resource}
        keyUnreadable={keyUnreadable}
        runtimeReachable={runtimeReachable}
      />
    </>
  );
}
