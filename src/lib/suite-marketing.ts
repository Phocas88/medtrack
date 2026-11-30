import type { SuiteProductId } from './product-suite';

type SuiteStory = {
  headline: string;
  description: string;
  features: string[];
  example: {
    title: string;
    reference: string;
    status: string;
    metrics: [label: string, value: string][];
    rows: [name: string, detail: string, value: string][];
    outcome: string;
  };
};

export const suiteMarketing = {
  "purchasing": {
    "headline": "Approve purchase orders and match supplier invoices.",
    "description": "Give purchasing and accounts payable a shared view of what you ordered, what arrived, and what the supplier billed.",
    "features": [
      "Route purchase orders through approval steps based on their value.",
      "Match invoices to ordered prices and received quantities before export.",
      "Give suppliers their own access to purchase order history."
    ],
    "example": {
      "title": "Supplier invoice matching",
      "reference": "PO-1072 · Northline Packaging",
      "status": "Needs review",
      "metrics": [
        [
          "Ordered",
          "240"
        ],
        [
          "Received",
          "192"
        ],
        [
          "Invoiced",
          "240"
        ]
      ],
      "rows": [
        [
          "Double-wall carton",
          "CTN-18 · $1.85 per unit",
          "$444.00"
        ],
        [
          "Quantity exception",
          "Units billed above receipts",
          "48 units"
        ]
      ],
      "outcome": "Review the quantity difference before approving the invoice."
    }
  },
  "analytics": {
    "headline": "Follow every warehouse KPI back to its source.",
    "description": "Compare warehouse performance in interactive charts and open the orders, lots, counts, and tasks behind each number.",
    "features": [
      "Track 37 warehouse KPIs across inventory, orders, receiving, counts, and floor work.",
      "Compare periods and warehouses, then drill from a chart into its source records.",
      "Save dashboards, schedule inventory reports, and export data to CSV."
    ],
    "example": {
      "title": "Inventory movement by SKU",
      "reference": "East warehouse · Last 30 days",
      "status": "Daily report",
      "metrics": [
        [
          "Received",
          "984"
        ],
        [
          "Shipped",
          "60"
        ],
        [
          "Stock changes",
          "8"
        ]
      ],
      "rows": [
        [
          "CTN-18",
          "Double-wall carton",
          "+420 units"
        ],
        [
          "TAPE-72",
          "Reinforced packing tape",
          "+360 units"
        ]
      ],
      "outcome": "Save this view to compare the same SKUs at the start of each shift."
    }
  },
  "commerce": {
    "headline": "Give wholesale buyers a self-service storefront.",
    "description": "Let buyers sign in to see their prices, order again, and check invoices from the same account.",
    "features": [
      "Set customer-specific volume pricing and payment terms.",
      "Let buyers reorder, download invoices, and request returns.",
      "Sync stock and shipment updates with connected WooCommerce stores."
    ],
    "example": {
      "title": "Wholesale order",
      "reference": "Harborline Wholesale · Eastbay Retail",
      "status": "Net 30",
      "metrics": [
        [
          "Cartons",
          "50"
        ],
        [
          "Volume price",
          "$2.95"
        ],
        [
          "Order total",
          "$222.50"
        ]
      ],
      "rows": [
        [
          "Double-wall carton",
          "50 × $2.95",
          "$147.50"
        ],
        [
          "Reinforced packing tape",
          "12 × $6.25",
          "$75.00"
        ]
      ],
      "outcome": "The account’s price break applies automatically at 50 cartons."
    }
  },
  "pos": {
    "headline": "Sell at the counter from your warehouse stock.",
    "description": "Scan items, collect payment, and update inventory from the same register. Close the shift with the drawer balanced.",
    "features": [
      "Assign cashiers to registers and accept cash or payments through a connected Stripe Terminal reader.",
      "Refund against the original receipt or post a cash exchange.",
      "Reconcile counted cash and card settlements at closeout."
    ],
    "example": {
      "title": "Trade counter checkout",
      "reference": "Register 02 · Open shift",
      "status": "Ready to pay",
      "metrics": [
        [
          "Items",
          "3"
        ],
        [
          "Total",
          "$23.15"
        ],
        [
          "Stock",
          "East warehouse"
        ]
      ],
      "rows": [
        [
          "Double-wall carton",
          "CTN-18 · 1 unit",
          "$3.40"
        ],
        [
          "Reinforced packing tape",
          "TAPE-72 · 1 unit",
          "$6.25"
        ],
        [
          "Stretch pallet wrap",
          "WRAP-18 · 1 unit",
          "$13.50"
        ]
      ],
      "outcome": "Checkout posts the sale against inventory at the register’s location."
    }
  },
  "shipping": {
    "headline": "Handle parcel orders and freight in one workspace.",
    "description": "Choose a service, prepare paperwork, and track delivery from the same records you used to fulfill the order.",
    "features": [
      "Recommend parcel services by destination, weight, and speed.",
      "Compare freight rates and book pickups through a connected ShipStation account.",
      "Print bills of lading and keep proof of delivery with the load."
    ],
    "example": {
      "title": "Freight load FL-1042",
      "reference": "East warehouse → Riverside Distribution",
      "status": "Pickup booked",
      "metrics": [
        [
          "Service",
          "Standard LTL"
        ],
        [
          "Quoted rate",
          "$384.90"
        ],
        [
          "Pickup",
          "9 AM–1 PM"
        ]
      ],
      "rows": [
        [
          "Pickup confirmation",
          "Regional Freight",
          "PK-38142"
        ],
        [
          "Bill of lading",
          "Shipment paperwork",
          "Ready"
        ]
      ],
      "outcome": "Keep the pickup reference, paperwork, and delivery proof on the load."
    }
  },
  "manufacturing": {
    "headline": "Track what each production run used and cost.",
    "description": "Schedule work from released bills of materials and trace finished goods back to their component lots.",
    "features": [
      "Version multilevel bills of materials and schedule work by center.",
      "Post partial production, scrap, and units held for rework.",
      "Calculate actual material, labor, and overhead costs."
    ],
    "example": {
      "title": "Production order WO-418",
      "reference": "Outbound packing kit · Packing Cell",
      "status": "In progress",
      "metrics": [
        [
          "Planned",
          "40"
        ],
        [
          "Produced",
          "22"
        ],
        [
          "Run cost",
          "$299.50"
        ]
      ],
      "rows": [
        [
          "Rework hold",
          "Units awaiting inspection",
          "2 units"
        ],
        [
          "Scrap recorded",
          "Removed from available stock",
          "1 unit"
        ],
        [
          "Still to run",
          "Remaining scheduled units",
          "15 units"
        ]
      ],
      "outcome": "Trace finished units to the lots consumed and their actual costs."
    }
  }
} satisfies Record<SuiteProductId, SuiteStory>;
