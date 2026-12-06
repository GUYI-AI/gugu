/**
 * 认领者声明「这条消息在任何字节到达 provider 之前就被拒了」(结构标记,❌ 不用 instanceof:会话页 bundle 与
 * 宿主 bundle 各自求值同一份源,类跨不过去)。这种拒绝不是「结果未知」——行该落 `failed` 收据并显形,
 * 而不是停在 `dispatching` 等一个永远不来的结果(#4896 就绪预算到点那一格)。
 */
export function isDeliveryRejectedBeforeAdmission(error: unknown): boolean {
  return (error as { deliveryRejectedBeforeAdmission?: unknown } | null)?.deliveryRejectedBeforeAdmission === true;
}
