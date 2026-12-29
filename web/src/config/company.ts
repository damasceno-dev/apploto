export function companyDetails(env: NodeJS.ProcessEnv, required: boolean) {
  const fields = [
    'LOTO_COMPANY_NAME',
    'LOTO_COMPANY_CNPJ',
    'LOTO_COMPANY_ADDRESS',
    'LOTO_SUPPORT_EMAIL',
  ] as const;
  const missing = fields.filter((key) => !env[key]?.trim());
  if (required && missing.length)
    throw new Error(
      'Dados obrigatórios para publicar a política de privacidade do Lotero. Preencha ' +
        missing.join(', '),
    );
  const contact = env.LOTO_SUPPORT_EMAIL?.trim();
  if (contact && !/^[^\s@?#&:]+@[^\s@?#&:]+\.[^\s@?#&:]+$/.test(contact))
    throw new Error('LOTO_SUPPORT_EMAIL deve ser um endereço de e-mail.');
  return {
    name: env.LOTO_COMPANY_NAME?.trim(),
    cnpj: env.LOTO_COMPANY_CNPJ?.trim(),
    address: env.LOTO_COMPANY_ADDRESS?.trim(),
    contact,
  };
}
