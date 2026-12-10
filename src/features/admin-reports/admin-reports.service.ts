import { BookingModel } from "../../models/booking.model.js";
import { OrderModel } from "../../models/order.model.js";
import { CustomerModel } from "../../models/customer.model.js";

const MONTH_FORMAT = "%Y-%m";

function monthsAgo(n: number) {
  const date = new Date();
  date.setMonth(date.getMonth() - n);
  date.setDate(1);
  date.setHours(0, 0, 0, 0);
  return date;
}

export async function getReportsOverview() {
  const since = monthsAgo(11);

  const [
    bookingRevenueByMonth,
    orderRevenueByMonth,
    bookingsByStatus,
    ordersByStatus,
    topPoojas,
    topProducts,
    newCustomersByMonth,
    totals,
  ] = await Promise.all([
    BookingModel.aggregate([
      { $unwind: "$payments" },
      { $match: { "payments.status": "success", "payments.recordedAt": { $gte: since } } },
      {
        $group: {
          _id: { $dateToString: { format: MONTH_FORMAT, date: "$payments.recordedAt" } },
          total: { $sum: "$payments.amount" },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    OrderModel.aggregate([
      { $match: { paymentStatus: "paid", createdAt: { $gte: since } } },
      {
        $group: {
          _id: { $dateToString: { format: MONTH_FORMAT, date: "$createdAt" } },
          total: { $sum: "$total" },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    BookingModel.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { count: -1 } }]),
    OrderModel.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { count: -1 } }]),
    BookingModel.aggregate([
      // Catalogue pujas and hand-typed ("Other") ones both count.
      { $match: { $or: [{ pooja: { $ne: null } }, { "pujaItems.0": { $exists: true } }] } },
      // Every puja of a multi-puja booking counts (times its quantity), not just the first.
      {
        $project: {
          lines: {
            $cond: [
              { $gt: [{ $size: { $ifNull: ["$pujaItems", []] } }, 0] },
              { $map: { input: "$pujaItems", as: "i", in: { pooja: "$$i.pooja", custom: { $cond: [{ $ifNull: ["$$i.pooja", false] }, null, { $toLower: "$$i.name" }] }, label: "$$i.name", qty: "$$i.quantity" } } },
              [{ pooja: "$pooja", custom: null, label: null, qty: 1 }],
            ],
          },
        },
      },
      { $unwind: "$lines" },
      { $group: { _id: { pooja: "$lines.pooja", custom: "$lines.custom" }, label: { $first: "$lines.label" }, count: { $sum: "$lines.qty" } } },
      { $sort: { count: -1 } },
      { $limit: 5 },
      { $lookup: { from: "poojas", localField: "_id.pooja", foreignField: "_id", as: "pooja" } },
      { $project: { _id: 0, name: { $ifNull: [{ $first: "$pooja.name" }, "$label"] }, count: 1 } },
    ]),
    OrderModel.aggregate([
      { $unwind: "$items" },
      { $group: { _id: "$items.name", count: { $sum: "$items.quantity" } } },
      { $sort: { count: -1 } },
      { $limit: 5 },
      { $project: { _id: 0, name: "$_id", count: 1 } },
    ]),
    CustomerModel.aggregate([
      { $match: { createdAt: { $gte: since } } },
      { $group: { _id: { $dateToString: { format: MONTH_FORMAT, date: "$createdAt" } }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
    Promise.all([
      BookingModel.countDocuments(),
      OrderModel.countDocuments(),
      CustomerModel.countDocuments(),
    ]),
  ]);

  return {
    bookingRevenueByMonth,
    orderRevenueByMonth,
    bookingsByStatus,
    ordersByStatus,
    topPoojas,
    topProducts,
    newCustomersByMonth,
    totals: {
      totalBookings: totals[0],
      totalOrders: totals[1],
      totalCustomers: totals[2],
    },
  };
}
