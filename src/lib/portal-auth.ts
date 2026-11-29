import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { enforceRateLimit } from "@/lib/distributed-rate-limit";
import { HttpError } from "@/lib/server-auth";
import { demoSessionExpiry } from "@/lib/demo-session";
export async function requirePortalCustomer(customerId?: string) {
  const session = await createClient();
  const {
    data: { user },
  } = await session.auth.getUser();
  if (!user) throw new HttpError(401, "Sign in required");
  const demoExpiry = demoSessionExpiry(user);
  if (demoExpiry && Date.parse(demoExpiry) <= Date.now()) {
    throw new HttpError(403, "The demo session has ended");
  }
  await enforceRateLimit("portal", user.id, 120);
  let query = createServiceClient()
    .from("portal_memberships")
    .select(
      "customer_id,tenant_id,customer:customers!inner(id,tenant_id,name,email,phone,ship_to_address,price_tier_id)",
    )
    .eq("auth_user_id", user.id)
    .eq("customer.is_archived", false);
  if (customerId) query = query.eq("customer_id", customerId);
  const { data, error } = await query.order("created_at").limit(2);
  if (error || !data?.length)
    throw new HttpError(403, "No portal access for this account");
  if (data.length > 1 && !customerId)
    throw new HttpError(409, "Choose a supplier account");
  return { membership: data[0], session };
}
