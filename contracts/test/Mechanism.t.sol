// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Mechanism} from "../Mechanism.sol";

interface Vm {
    function prank(address) external;
    function deal(address, uint256) external;
    function expectRevert(bytes calldata) external;
}

contract MechanismTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    Mechanism m;
    address seller = address(0x5e11);
    address b1 = address(0xb1);
    address b2 = address(0xb2);
    bytes32 salt = keccak256("salt");
    bytes32 bSalt = keccak256("benchmark");
    uint256 id;
    uint256 U;
    // seller floor 150, b1 cap 300: seller opens, alternating, 3 rounds, δ = 0.9 -> SPE 150 + 150 * 0.91 = 286
    uint256 constant SPE = 286;
    bytes32 constant TERMS = keccak256("item+clauses"); // any 32-byte value: the referee stores sha256 hashes
    bytes32 constant FINAL = keccak256("full terms json");

    function _rules(bool sellerFirst, bool alternating) internal pure returns (Mechanism.Rules memory) {
        return Mechanism.Rules(3, sellerFirst, alternating, 1, 9000, 100, 400, 10);
    }

    function setUp() public {
        m = new Mechanism();
        U = m.UNIT();
        vm.deal(b1, 1000 * U);
        vm.deal(b2, 1000 * U);
        id = _open(true, true);
    }

    function _open(bool sellerFirst, bool alternating) internal returns (uint256 i) {
        bytes32 bench = keccak256(abi.encodePacked(SPE, uint256(150), uint256(300), bSalt));
        vm.prank(seller);
        i = m.open(true, address(this), _rules(sellerFirst, alternating), keccak256(abi.encodePacked(uint256(150), salt)), bench, TERMS);
        vm.prank(b1);
        m.join(i, keccak256(abi.encodePacked(uint256(300), salt)));
        vm.prank(b2);
        m.join(i, keccak256(abi.encodePacked(uint256(250), salt)));
    }

    function _bid(address who, uint8 round, uint256 price, uint256 value) internal {
        vm.prank(who);
        m.bid{value: value}(id, round, price);
    }

    function _accept(address who, uint8 round, address proposer, uint256 value) internal {
        vm.prank(who);
        m.accept{value: value}(id, round, proposer);
    }

    // [floor, cap, sellerFirst, alternating, rounds, deltaBps, price], same vectors as test/solver.test.js
    function test_spePriceMatchesSolverVectors() public view {
        require(m.spePrice(100, 200, true, true, 3, 9000) == 191, "v1");
        require(m.spePrice(100, 200, false, true, 3, 9000) == 109, "v2");
        require(m.spePrice(100, 200, true, true, 6, 9000) == 124, "v3");
        require(m.spePrice(100, 200, false, true, 4, 9000) == 182, "v4");
        require(m.spePrice(100, 200, true, false, 5, 9000) == 200, "v5");
        require(m.spePrice(100, 200, false, false, 3, 9000) == 100, "v6");
        require(m.spePrice(27, 34, true, true, 6, 9000) == 28, "v7");
        require(m.spePrice(250, 250, true, true, 5, 9000) == 250, "v8");
    }

    function test_sellerAcceptsBestBuyerOfferAndPays() public {
        _bid(seller, 1, 380, 0);
        _bid(b1, 2, 200, 200 * U);
        _bid(b2, 2, 210, 210 * U);
        _accept(seller, 2, b2, 0);
        m.settle(id, b2, true, 210, "A", "B", FINAL);
        require(seller.balance == 210 * U, "seller paid");
        require(b2.balance == 1000 * U - 210 * U && b1.balance == 1000 * U, "winner pays, loser refunded");
        require(address(m).balance == 0, "nothing stuck");
        require(m.get(id).seller == seller && m.get(id).buyer == b2 && m.get(id).price == 210, "deal record");
    }

    function test_buyerAcceptsSellerAskWithEscrow() public {
        _bid(seller, 1, 250, 0);
        vm.prank(b1);
        vm.expectRevert(bytes("escrow too low"));
        m.accept{value: 100 * U}(id, 1, seller);
        _accept(b1, 1, seller, 250 * U);
        m.settle(id, b1, true, 250, "B", "A", FINAL);
        require(seller.balance == 250 * U && b1.balance == 750 * U, "paid at the ask");
    }

    function test_turnOrderIsEnforced() public {
        vm.prank(b1);
        vm.expectRevert(bytes("not your turn"));
        m.bid{value: 200 * U}(id, 1, 200);
        _bid(seller, 1, 380, 0);
        vm.prank(seller);
        vm.expectRevert(bytes("not your turn"));
        m.bid(id, 2, 370);
        vm.prank(seller);
        vm.expectRevert(bytes("not your turn"));
        m.accept(id, 1, seller);
    }

    function test_roundLimitAndNoGoingBack() public {
        _bid(seller, 1, 380, 0);
        _bid(b1, 2, 200, 200 * U);
        vm.prank(seller);
        vm.expectRevert(bytes("bad round"));
        m.bid(id, 1, 370);
        vm.prank(seller);
        vm.expectRevert(bytes("bad round"));
        m.bid(id, 5, 370);
    }

    function test_oneSidedKeepsTheSameProposer() public {
        id = _open(true, false);
        _bid(seller, 1, 380, 0);
        _bid(seller, 2, 350, 0);
        vm.prank(b1);
        vm.expectRevert(bytes("not your turn"));
        m.bid{value: 300 * U}(id, 2, 300);
        _accept(b1, 2, seller, 350 * U);
        m.settle(id, b1, true, 350, "A", "C", FINAL);
        require(seller.balance == 350 * U, "paid");
    }

    function test_settleMustMatchTheAcceptedDeal() public {
        _bid(seller, 1, 260, 0);
        vm.expectRevert(bytes("not the accepted deal"));
        m.settle(id, b1, true, 260, "A", "A", FINAL);
        _accept(b1, 1, seller, 260 * U);
        vm.expectRevert(bytes("not the accepted deal"));
        m.settle(id, b1, true, 200, "A", "A", FINAL);
        vm.prank(b2);
        vm.expectRevert(bytes("closed"));
        m.bid{value: 300 * U}(id, 2, 300);
    }

    function test_noDealRefundsEverything() public {
        _bid(seller, 1, 380, 0);
        _bid(b1, 2, 200, 200 * U);
        _bid(b2, 2, 220, 220 * U);
        m.settle(id, address(0), false, 0, "C", "C", FINAL);
        require(b1.balance == 1000 * U && b2.balance == 1000 * U && seller.balance == 0, "all refunded");
        require(m.get(id).settled && !m.get(id).deal, "recorded as no deal");
    }

    function test_onlyRefereeSettlesAndVerifies() public {
        vm.prank(seller);
        vm.expectRevert(bytes("not referee"));
        m.settle(id, b1, false, 0, "A", "A", FINAL);
        vm.prank(seller);
        vm.expectRevert(bytes("not referee"));
        m.verifyBenchmark(id, b1, SPE, bSalt);
    }

    function test_revealChecksCommitmentAndStoresValue() public {
        vm.prank(b1);
        vm.expectRevert(bytes("bad reveal"));
        m.reveal(id, 301, salt);
        vm.prank(b1);
        m.reveal(id, 300, salt);
        require(m.revealed(id, b1) && m.revealedValue(id, b1) == 300, "revealed");
    }

    function test_benchmarkIsRecomputedFromRevealedEnvelopes() public {
        vm.expectRevert(bytes("envelopes not open"));
        m.verifyBenchmark(id, b1, SPE, bSalt);
        vm.prank(seller);
        m.reveal(id, 150, salt);
        vm.prank(b1);
        m.reveal(id, 300, salt);
        vm.expectRevert(bytes("bad benchmark commit"));
        m.verifyBenchmark(id, b1, SPE + 1, bSalt);
        m.verifyBenchmark(id, b1, SPE, bSalt);
        require(m.get(id).benchmark == SPE, "stored");
    }

    function test_benchmarkMismatchIsCaught() public {
        // a referee that committed to a wrong number cannot pass verification
        bytes32 wrong = keccak256(abi.encodePacked(uint256(200), uint256(150), uint256(300), bSalt));
        vm.prank(seller);
        uint256 id2 = m.open(true, address(this), _rules(true, true), keccak256(abi.encodePacked(uint256(150), salt)), wrong, TERMS);
        vm.prank(b1);
        m.join(id2, keccak256(abi.encodePacked(uint256(300), salt)));
        vm.prank(seller);
        m.reveal(id2, 150, salt);
        vm.prank(b1);
        m.reveal(id2, 300, salt);
        vm.expectRevert(bytes("benchmark mismatch"));
        m.verifyBenchmark(id2, b1, 200, bSalt);
    }

    function test_buyerOpenerEscrowsAndBuyerFirst() public {
        address bb = address(0xbb);
        vm.deal(bb, 1000 * U);
        vm.prank(bb);
        uint256 id2 = m.open(false, address(this), _rules(false, true), bytes32(uint256(1)), bytes32(0), TERMS);
        vm.prank(seller);
        m.join(id2, bytes32(uint256(2)));
        vm.prank(bb);
        m.bid{value: 250 * U}(id2, 1, 250);
        vm.prank(seller);
        m.accept(id2, 1, bb);
        m.settle(id2, seller, true, 250, "A", "A", FINAL);
        require(seller.balance == 250 * U && m.get(id2).seller == seller, "seller paid");
    }

    function test_mockRevenueReportOnlyByReferee() public {
        _bid(seller, 1, 220, 0);
        _accept(b1, 1, seller, 220 * U);
        m.settle(id, b1, true, 220, "A", "B", FINAL);
        m.reportRevenue(id, 1000);
        vm.prank(seller);
        vm.expectRevert(bytes("not referee"));
        m.reportRevenue(id, 1);
    }

    function test_termsHashesAreStored() public {
        require(m.get(id).termsHash == TERMS && m.get(id).finalTerms == 0, "committed at open");
        _bid(seller, 1, 250, 0);
        _accept(b1, 1, seller, 250 * U);
        m.settle(id, b1, true, 250, "A", "B", FINAL);
        require(m.get(id).finalTerms == FINAL && m.get(id).termsHash == TERMS, "final terms at settle");
    }
}
