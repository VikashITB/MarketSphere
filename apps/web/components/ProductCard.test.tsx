import { render, screen } from '@testing-library/react';
import { ProductCard } from './ProductCard';
const product = { id: '1', name: 'Trail Bottle', slug: 'trail-bottle', category: 'outdoors', status: 'active', seller: { displayName: 'Seller One', slug: 'seller-one' }, skus: [{ id: 'sku', skuCode: 'TB-1', price: 799, currency: 'INR', attributes: {}, stockOnHand: 4, reservedQty: 1, availableQty: 3 }] };
test('renders product price, seller, and availability', () => { render(<ProductCard product={product}/>); expect(screen.getByText('Trail Bottle')).toBeInTheDocument(); expect(screen.getByText(/Seller One/)).toBeInTheDocument(); expect(screen.getByText('3 available')).toBeInTheDocument(); });
