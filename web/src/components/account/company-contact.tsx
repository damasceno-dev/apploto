import 'server-only';
import { companyDetails } from '@/config/company';

export function CompanyContact() {
  const { name, cnpj, address, contact } = companyDetails(
    process.env,
    process.env.NODE_ENV === 'production',
  );
  return (
    <section className="border-t border-border-default pt-4 [overflow-wrap:anywhere]">
      <h2 className="type-section-title">Quem responde pelo Lotero</h2>
      <address className="not-italic">
        {name}
        <br />
        CNPJ {cnpj}
        <br />
        {address}
        <br />
        {contact ? (
          <a className="underline" href={'mailto:' + contact}>
            {contact}
          </a>
        ) : (
          'Contato não configurado neste ambiente.'
        )}
      </address>
    </section>
  );
}
